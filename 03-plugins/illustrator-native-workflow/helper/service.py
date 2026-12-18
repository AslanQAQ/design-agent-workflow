"""On-demand localhost bridge. No startup registration, auto-restart or token logs."""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import socket
import threading
import uuid
from http import HTTPStatus
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from illustrator_mcp.bridge import BridgeHandler, BridgeServer, BridgeState
from illustrator_mcp import server as mcp_module

MANAGER = "illustrator-native-workflow"
VERSION = "1.1.0"
TOOLS = {"health_check", "run_script", "validate_document", "run_and_validate", "export_preview"}


class ExclusiveHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = False

    def server_bind(self):
        if os.name == 'nt':
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


class ManagedBridge(BridgeServer):
    def __init__(self, loop, port, token):
        self.token = token
        self.state = BridgeState(loop, token)
        handler = type('BoundBridgeHandler', (BridgeHandler,), {'state': self.state})
        self.httpd = ExclusiveHTTPServer(('127.0.0.1', port), handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)


class Lifecycle:
    def __init__(self, loop):
        self.loop = loop
        self.instance = uuid.uuid4().hex
        self.lock = threading.Lock()
        self.active = 0
        self.stopping = False
        self.stop = asyncio.Event()


class ManagedHandler(BridgeHandler):
    lifecycle: Lifecycle

    def status(self):
        with self.lifecycle.lock:
            with self.state.lock:
                pending = len(self.state.pending)
            return {"ok": True, "managedBy": MANAGER, "version": VERSION,
                    "instance": self.lifecycle.instance, "pid": os.getpid(),
                    "activeCommands": self.lifecycle.active, "pendingCommands": pending,
                    "stopping": self.lifecycle.stopping,
                    "cepConnected": self.state.cep_connected()}

    def do_GET(self):
        if urlparse(self.path).path != "/control/status":
            return super().do_GET()
        if self.headers.get("Origin") or not self._authorized():
            return self._send_json(HTTPStatus.UNAUTHORIZED, {"ok": False, "error": "Unauthorized"})
        self._send_json(HTTPStatus.OK, self.status())

    def do_POST(self):
        route = urlparse(self.path).path
        if route not in ("/command", "/control/stop"):
            return super().do_POST()
        if self.headers.get("Origin") or not self._authorized():
            return self._send_json(HTTPStatus.UNAUTHORIZED, {"ok": False, "error": "Unauthorized"})
        request = self._read_json()
        if request is None:
            return self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Invalid request"})
        if route == "/control/stop":
            with self.lifecycle.lock:
                with self.state.lock:
                    busy = bool(self.state.pending) or self.lifecycle.active > 0
                if request.get("instance") != self.lifecycle.instance:
                    return self._send_json(HTTPStatus.CONFLICT, {"ok": False, "error": "Instance changed; check again"})
                if busy:
                    return self._send_json(HTTPStatus.CONFLICT, {"ok": False, "error": "Drawing is in progress; connection kept running"})
                self.lifecycle.stopping = True
            self._send_json(HTTPStatus.OK, {"ok": True, "stopping": True})
            self.lifecycle.loop.call_soon_threadsafe(self.lifecycle.stop.set)
            return
        name = request.get("tool")
        arguments = request.get("arguments", {})
        if name not in TOOLS or not isinstance(arguments, dict):
            return self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Invalid tool request"})
        with self.lifecycle.lock:
            if self.lifecycle.stopping or self.lifecycle.active:
                return self._send_json(HTTPStatus.CONFLICT, {"ok": False, "error": "Connection busy; do not repeat edits blindly"})
            self.lifecycle.active += 1
        try:
            future = asyncio.run_coroutine_threadsafe(
                mcp_module.handle_call_tool(name, arguments), self.lifecycle.loop)
            content = future.result(timeout=130)
            result = json.loads(next(item.text for item in content if item.type == "text"))
            self._send_json(HTTPStatus.OK, result)
        except Exception:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR,
                            {"ok": False, "error": "Command failed; inspect Illustrator before retrying"})
        finally:
            with self.lifecycle.lock:
                self.lifecycle.active -= 1


async def serve(config_path):
    config = json.loads(Path(config_path).read_text(encoding="utf-8-sig"))
    port, token = config.get("port"), config.get("token")
    if type(port) is not int or not 1024 <= port <= 65535 or not isinstance(token, str) or len(token) < 32:
        raise ValueError("Invalid local bridge configuration")
    loop = asyncio.get_running_loop()
    lifecycle = Lifecycle(loop)
    bridge = ManagedBridge(loop, port, token)
    bridge.httpd.RequestHandlerClass = type("BoundManagedHandler", (ManagedHandler,),
        {"state": bridge.state, "lifecycle": lifecycle})
    mcp_module.bridge = bridge
    bridge.start()
    try:
        await lifecycle.stop.wait()
    finally:
        bridge.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    args = parser.parse_args()
    try:
        asyncio.run(serve(args.config))
    except KeyboardInterrupt:
        pass
    except Exception:
        # pythonw has no console; deliberately never persist exception payloads or credentials.
        raise SystemExit(1)
