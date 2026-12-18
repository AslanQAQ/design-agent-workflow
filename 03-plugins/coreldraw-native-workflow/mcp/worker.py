"""STA COM owner. Exists only while the MCP connection exists."""
import contextlib
import ctypes
from ctypes import wintypes
import io
import json
import os
from pathlib import Path
import sys
import uuid
import winreg

import pythoncom
import win32api
import win32com.client
import win32process

APP = None
TOKENS = {}
C = {"cdrMillimeter": 3, "cdrPNG": 802, "cdrRGBColorImage": 4, "cdrCurrentPage": 1, "cdrTextShape": 6, "cdrRectangleShape": 1}
KERNEL = ctypes.WinDLL("kernel32", use_last_error=True)
KERNEL.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
KERNEL.CreateMutexW.restype = wintypes.HANDLE
KERNEL.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
KERNEL.WaitForSingleObject.restype = wintypes.DWORD
KERNEL.ReleaseMutex.argtypes = [wintypes.HANDLE]
KERNEL.CloseHandle.argtypes = [wintypes.HANDLE]


@contextlib.contextmanager
def command_lock():
    handle = KERNEL.CreateMutexW(None, False, "Local\\CodexCorelDRAW27Command")
    if not handle:
        raise OSError(ctypes.get_last_error(), "Cannot acquire command lock")
    acquired = False
    try:
        state = KERNEL.WaitForSingleObject(handle, 0)
        if state not in (0, 0x80):
            raise RuntimeError("CorelDRAW is busy in another plugin call; no operation started")
        acquired = True
        yield
    finally:
        if acquired:
            KERNEL.ReleaseMutex(handle)
        KERNEL.CloseHandle(handle)


def processes():
    found = []
    for pid in win32process.EnumProcesses():
        try:
            handle = win32api.OpenProcess(0x410, False, pid)
            try:
                path = win32process.GetModuleFileNameEx(handle, 0)
                if Path(path).name.lower() == "coreldrw.exe":
                    found.append({"pid": pid, "path": path})
            finally:
                handle.Close()
        except Exception:
            continue
    return found


def absolute(value, suffix=None):
    if not isinstance(value, str) or not Path(value).is_absolute():
        raise ValueError("An absolute local file path is required")
    p = Path(value).resolve()
    if str(p).startswith("\\\\"):
        raise ValueError("Network paths are not supported")
    if suffix and p.suffix.lower() != suffix:
        raise ValueError("Expected " + suffix + " file")
    return p


def document(target):
    if APP is None:
        raise ValueError("Call start_connection first")
    if target in TOKENS:
        doc = TOKENS[target]
        _ = doc.Name  # Ensure the document is still alive.
        return doc
    path = absolute(target, ".cdr")
    for doc in APP.Documents:
        if doc.FullFileName and os.path.normcase(doc.FullFileName) == os.path.normcase(str(path)):
            return doc
    raise ValueError("Target document is not open; use open_document with the exact path")


def describe(doc):
    totals = {"text_objects": 0, "bitmap_objects": 0, "objects_including_group_children": 0}
    def shape_info(shape):
        totals["objects_including_group_children"] += 1
        row = {"name": shape.Name, "type": shape.Type}
        if shape.Type == 6:
            totals["text_objects"] += 1
            row["text"] = shape.Text.Story.Text
            row["font"] = shape.Text.Story.Font
        if shape.Type == 5:
            totals["bitmap_objects"] += 1
        if shape.Type == 7:
            row["children"] = [shape_info(s) for s in shape.Shapes]
        return row
    pages = [{"index": page.Index, "width_mm": round(APP.ConvertUnits(page.SizeWidth, doc.Unit, 3), 8), "height_mm": round(APP.ConvertUnits(page.SizeHeight, doc.Unit, 3), 8), "layers": [{"name": layer.Name, "shapes": [shape_info(s) for s in layer.Shapes]} for layer in page.Layers]} for page in doc.Pages]
    return {"name": doc.Name, "path": doc.FullFileName, "dirty": bool(doc.Dirty), "unit": doc.Unit, "pages": pages, **totals}


def execute(req):
    global APP
    name, a = req["name"], req["args"]
    if name == "health_check":
        try:
            with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, "CorelDRAW.Application.27\\CLSID"):
                registered = True
        except FileNotFoundError:
            registered = False
        return {"ok": True, "registered": registered, "processes": processes(), "connection_owned_by_this_session": APP is not None, "live_com_checked": False}
    if name == "start_connection":
        if APP is None:
            APP = win32com.client.dynamic.Dispatch("CorelDRAW.Application.27")
        APP.Visible = True
        return {"ok": True, "version": APP.Version, "documents": [{"name": d.Name, "path": d.FullFileName, "dirty": bool(d.Dirty)} for d in APP.Documents]}
    if APP is None:
        raise ValueError("Call start_connection first")
    if name == "open_document":
        path = absolute(a["path"], ".cdr")
        if not path.is_file():
            raise ValueError("CDR file does not exist")
        for d in APP.Documents:
            if d.FullFileName and os.path.normcase(d.FullFileName) == os.path.normcase(str(path)):
                return {"ok": True, "reused": True, "document": describe(d)}
        return {"ok": True, "reused": False, "document": describe(APP.OpenDocument(str(path)))}
    if name == "run_script":
        code = compile(a["code"], "<authorized-coreldraw-script>", "exec")
        if a.get("create_document"):
            if a.get("document"):
                raise ValueError("Choose either create_document or document")
            d = APP.CreateDocument()
            token = "new:" + req["session"] + ":" + uuid.uuid4().hex
            TOKENS[token] = d
        else:
            token = a.get("document", "")
            d = document(token)
        ctx = {"app": APP, "doc": d, "C": C, "data": a.get("data", {}), "result": None}
        output = io.StringIO()
        try:
            with contextlib.redirect_stdout(output):
                exec(code, ctx, ctx)
        except Exception as exc:
            raise RuntimeError(f"Script failed; partial changes may remain. Document token: {token}. {type(exc).__name__}: {exc}")
        return {"ok": True, "document_token": token, "document": describe(d), "result": ctx["result"], "stdout": output.getvalue()[:4000]}
    d = document(a["document"])
    if name == "inspect_document":
        return {"ok": True, "document": describe(d)}
    if name == "save_document":
        p = absolute(a["output_path"], ".cdr")
        if p.exists() and not a.get("overwrite", False):
            raise ValueError("Output exists. Use a new version path, or obtain explicit overwrite authorization.")
        if not p.parent.is_dir():
            raise ValueError("Output folder must already exist")
        # Never overwrite a different open document, even with overwrite=true.
        if any(other.FullFileName and os.path.normcase(other.FullFileName) == os.path.normcase(str(p)) and other._oleobj_ != d._oleobj_ for other in APP.Documents):
            raise ValueError("Output path belongs to another open document")
        d.SaveAs(str(p), APP.CreateStructSaveAsOptions())
        return {"ok": True, "bytes": p.stat().st_size, "document": describe(d)}
    if name == "export_preview":
        p = absolute(a["output_path"], ".png")
        if p.exists() or not p.parent.is_dir():
            raise ValueError("Choose an unused PNG path in an existing folder")
        width = a.get("width", 1600)
        if not isinstance(width, int) or isinstance(width, bool) or not 64 <= width <= 10000:
            raise ValueError("Width must be 64..10000")
        page = d.ActivePage
        height = max(1, round(width * page.SizeHeight / page.SizeWidth))
        if height > 10000 or width * height > 50000000:
            raise ValueError("Preview dimensions exceed the limit")
        f = d.ExportBitmap(str(p), 802, 1, 4, width, height, 96, 96, 1, False, a.get("transparent", False), True, False, 0, None, None)
        f.Finish()
        return {"ok": True, "path": str(p), "width": width, "height": height, "bytes": p.stat().st_size}
    if name == "close_document":
        if d.Dirty or not d.FullFileName:
            raise ValueError("Unsaved document or unsaved changes; close refused")
        path = d.FullFileName
        d.Close()
        for key in list(TOKENS):
            if TOKENS[key] is d:
                del TOKENS[key]
        return {"ok": True, "closed": path}
    raise ValueError("Unknown operation")


def main():
    pythoncom.CoInitialize()
    try:
        for line in sys.stdin:
            try:
                req = json.loads(line)
                with command_lock():
                    result = execute(req)
            except Exception as exc:
                result = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
            print(json.dumps(result, ensure_ascii=False, default=str), flush=True)
    finally:
        TOKENS.clear()
        pythoncom.CoUninitialize()


if __name__ == "__main__":
    main()
