"""Local MCP stdio adapter. Workers isolate COM hangs, not security permissions."""
import json
import os
from pathlib import Path
import subprocess
import sys
import uuid
import queue
import threading

ROOT = Path(__file__).resolve().parent.parent
WORKFLOW = (ROOT / "WORKFLOW.txt").read_text(encoding="utf-8")
SESSION = uuid.uuid4().hex
READ = False
STARTED = False
WORKER = None
REPLIES = None


def worker_call(payload):
    global WORKER, REPLIES
    if WORKER is None or WORKER.poll() is not None:
        WORKER = subprocess.Popen([sys.executable, "-u", str(ROOT / "mcp" / "worker.py")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8", creationflags=subprocess.CREATE_NO_WINDOW, env=os.environ | {"PYTHONIOENCODING": "utf-8"})
        REPLIES = queue.Queue()
        proc, replies = WORKER, REPLIES
        def read_lines():
            for line in proc.stdout:
                replies.put(line)
            replies.put(None)
        threading.Thread(target=read_lines, daemon=True).start()
    WORKER.stdin.write(payload + "\n")
    WORKER.stdin.flush()
    try:
        line = REPLIES.get(timeout=90)
    except queue.Empty:
        WORKER.terminate()
        WORKER.wait(timeout=5)
        raise TimeoutError("CorelDRAW operation timed out; outcome unknown. Worker stopped; application retained. Inspect UI/files before retrying.")
    if line is None:
        raise RuntimeError("COM worker exited; inspect CorelDRAW before reconnecting")
    return json.loads(line)


def schema(properties=None, required=None):
    return {"type": "object", "properties": properties or {}, "required": required or [], "additionalProperties": False}


S = {"type": "string"}
B = {"type": "boolean", "default": False}
DOC = {"type": "string", "description": "完整 CDR 文件路径，或本连接创建的新文档 token"}
TOOLS = [
    ("get_workflow", "读取 CorelDRAW 原生交付流程；所有其他调用前必读。", schema(), True),
    ("health_check", "只读检查安装登记及应用进程，不启动 CorelDRAW。", schema(), True),
    ("start_connection", "为已授权制作按需连接/启动 CorelDRAW，保持应用可见；不新建作品。", schema(), False),
    ("open_document", "打开明确指定的已有 CDR；已打开则复用，不替换其他文档。", schema({"path": S}, ["path"]), False),
    ("inspect_document", "只读核对已打开文档的尺寸、图层、文字、对象类型及字体，不隐式打开文件。", schema({"document": DOC}, ["document"]), True),
    ("run_script", "在明确目标 doc 上执行授权的 Python COM 绘图代码；可用 app、doc、C、data，将摘要赋给 result。具备当前用户权限，并非安全沙箱。默认不保存。", schema({"document": DOC, "create_document": B, "code": S, "data": {"type": "object"}}, ["code"]), False),
    ("save_document", "将明确目标另存为真实 .cdr；默认拒绝覆盖现有文件。", schema({"document": DOC, "output_path": S, "overwrite": B}, ["document", "output_path"]), False),
    ("export_preview", "从指定文档当前页导出 PNG。输出已存在时拒绝覆盖。", schema({"document": DOC, "output_path": S, "width": {"type": "integer", "minimum": 64, "maximum": 10000, "default": 1600}, "transparent": B}, ["document", "output_path"]), False),
    ("close_document", "关闭明确指定且没有未保存修改的文档，拒绝丢弃修改。", schema({"document": DOC}, ["document"]), False),
]


def call(name, args):
    global READ, STARTED
    spec = next((t for t in TOOLS if t[0] == name), None)
    if spec is None:
        raise ValueError("Unknown tool")
    if not isinstance(args, dict) or set(args) - set(spec[2]["properties"]):
        raise ValueError("Unexpected arguments")
    if any(k not in args for k in spec[2]["required"]):
        raise ValueError("Missing required arguments")
    if name == "get_workflow":
        READ = True
        return {"workflow": WORKFLOW}
    if name == "run_script" and "--allow-scripts" not in sys.argv[1:]:
        raise ValueError("Script execution disabled. Review the code before opting in with --allow-scripts.")
    if not READ:
        raise ValueError("Call get_workflow first")
    if name != "health_check" and name != "start_connection" and not STARTED:
        raise ValueError("Call start_connection for the authorized work first")
    payload = json.dumps({"name": name, "args": args, "session": SESSION}, ensure_ascii=False)
    try:
        result = worker_call(payload)
    except TimeoutError:
        STARTED = False
        raise
    if not result.get("ok"):
        raise RuntimeError(result.get("error", "Worker failed"))
    if name == "start_connection":
        STARTED = True
    return result


def dispatch(req):
    method = req.get("method")
    if method == "initialize":
        offered = req.get("params", {}).get("protocolVersion", "2024-11-05")
        supported = {"2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"}
        return {"protocolVersion": offered if offered in supported else "2025-11-25", "capabilities": {"tools": {}}, "serverInfo": {"name": "coreldraw-native-workflow", "version": "1.0.1"}, "instructions": WORKFLOW}
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": [{"name": n, "description": d, "inputSchema": s, "annotations": {"readOnlyHint": read, "destructiveHint": not read, "openWorldHint": n == "run_script"}} for n, d, s, read in TOOLS]}
    if method == "tools/call":
        try:
            p = req.get("params", {})
            result = call(p.get("name"), p.get("arguments", {}))
            return {"content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}], "isError": False}
        except Exception as exc:
            return {"content": [{"type": "text", "text": str(exc)}], "isError": True}
    raise ValueError("Method not found")


def main():
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        req = {}
        try:
            req = json.loads(line)
            if "id" not in req:
                continue
            response = {"jsonrpc": "2.0", "id": req["id"], "result": dispatch(req)}
        except Exception as exc:
            response = {"jsonrpc": "2.0", "id": req.get("id"), "error": {"code": -32603, "message": str(exc)}}
        print(json.dumps(response, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    try:
        main()
    finally:
        if WORKER is not None and WORKER.poll() is None:
            WORKER.stdin.close()
            try:
                WORKER.wait(timeout=5)
            except subprocess.TimeoutExpired:
                WORKER.terminate()
