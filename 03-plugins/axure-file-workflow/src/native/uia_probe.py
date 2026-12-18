"""Bounded UIA probe. No input injection, activation, or keyboard/mouse messages.

COM offsets and GUIDs are read from the installed Windows UIA type library.
AutoSetFocus is disabled on this client instance; no machine settings change.
"""
import sys
sys.coinit_flags = 0
import argparse
import ctypes as C
import json
from pathlib import Path
import uuid
import time
import pythoncom
import win32gui
import win32process

P = C.c_void_p
I = C.c_int32
U = C.c_uint32

class GUID(C.Structure):
    _fields_ = [("data", C.c_ubyte * 16)]
    def __init__(self, value):
        super().__init__()
        self.data[:] = uuid.UUID(str(value).strip("{}")).bytes_le

ole32 = C.OleDLL("ole32")
oleaut32 = C.WinDLL("oleaut32")
ole32.CoCreateInstance.argtypes = [C.POINTER(GUID), P, U, C.POINTER(GUID), C.POINTER(P)]
oleaut32.SysFreeString.argtypes = [P]
oleaut32.SysFreeString.restype = None
import os
lib = pythoncom.LoadTypeLib(os.path.join(os.environ['SystemRoot'], 'System32', 'UIAutomationCore.dll'))
types = {}
for index in range(lib.GetTypeInfoCount()):
    ti = lib.GetTypeInfo(index)
    at = ti.GetTypeAttr()
    name = lib.GetDocumentation(index)[0]
    methods = {}
    for j in range(at[6]):
        fd = ti.GetFuncDesc(j)
        key = ti.GetNames(fd[0])[0]
        if fd[4] == pythoncom.INVOKE_PROPERTYGET:
            key = "get_" + key
        elif fd[4] == pythoncom.INVOKE_PROPERTYPUT:
            key = "put_" + key
        methods[key] = fd[7]
    types[name] = (str(at[0]), methods)

def call(ptr, interface, name, argtypes, *args):
    offset = types[interface][1][name]
    table = C.cast(ptr, C.POINTER(P))[0]
    address = C.cast(table + offset, C.POINTER(P))[0]
    function = C.WINFUNCTYPE(I, P, *argtypes)(address)
    result = function(ptr, *args)
    if result < 0:
        raise OSError(f"{interface}.{name}: HRESULT 0x{result & 0xffffffff:08x}")

def release(ptr):
    if ptr and ptr.value:
        table = C.cast(ptr, C.POINTER(P))[0]
        address = C.cast(table + 2 * C.sizeof(P), C.POINTER(P))[0]
        C.WINFUNCTYPE(U, P)(address)(ptr)
        ptr.value = None

def out_ptr(ptr, interface, name, argtypes=(), args=()):
    result = P()
    call(ptr, interface, name, [*argtypes, C.POINTER(P)], *args, C.byref(result))
    return result

def number(ptr, interface, name):
    result = I()
    call(ptr, interface, "get_" + name, [C.POINTER(I)], C.byref(result))
    return result.value

def string(ptr, interface, name):
    result = out_ptr(ptr, interface, "get_" + name)
    try:
        return C.wstring_at(result) if result.value else ""
    finally:
        if result.value:
            oleaut32.SysFreeString(result)

def pattern(element, name, pattern_id):
    iid = GUID(types[name][0])
    try:
        return out_ptr(element, "IUIAutomationElement", "GetCurrentPatternAs",
                       [I, C.POINTER(GUID)], [pattern_id, C.byref(iid)])
    except OSError:
        return P()

def accessible_property(dispatch, name, *args):
    dispid = dispatch.GetIDsOfNames(name)
    return dispatch.Invoke(dispid, 0, pythoncom.DISPATCH_PROPERTYGET, True, *args)

def collapsed_children(pat):
    """Read IAccessible children directly; never perform their default actions."""
    native = out_ptr(pat, "IUIAutomationLegacyIAccessiblePattern", "GetIAccessible")
    if not native.value:
        return []
    try:
        dispatch = pythoncom.ObjectFromAddress(native.value, pythoncom.IID_IDispatch)
        count = accessible_property(dispatch, "accChildCount")
        rows = []
        # WinForms menus can report zero visible children while accChild can
        # still return their existing object. Read only, bounded at first null.
        for child_id in range(1, min(max(count, 1), 80) + 1):
            try:
                child = accessible_property(dispatch, "accChild", child_id)
                if child is None:
                    break
                rows.append({"childId": child_id,
                             "name": accessible_property(child, "accName", 0),
                             "role": accessible_property(child, "accRole", 0),
                             "childCount": accessible_property(child, "accChildCount")})
            except pythoncom.com_error as exc:
                rows.append({"childId": child_id, "error": str(exc)})
                break
        return {"reportedChildCount": count, "children": rows}
    finally:
        release(native)

def msaa_inspect(hwnd):
    oleacc = C.OleDLL("oleacc")
    oleacc.AccessibleObjectFromWindow.argtypes = [P, U, C.POINTER(GUID), C.POINTER(P)]
    native = P()
    iid = GUID("618736E0-3C3D-11CF-810C-00AA00389B71")
    oleacc.AccessibleObjectFromWindow(P(hwnd), 0xfffffffc, C.byref(iid), C.byref(native))
    rows = []
    def walk(dispatch, child_id=0, depth=0):
        if len(rows) > 120 or depth > 10:
            return
        row = {"depth": depth, "childId": child_id}
        for key in ["accName", "accRole", "accState"]:
            try:
                row[key] = accessible_property(dispatch, key, child_id)
            except pythoncom.com_error as exc:
                row[key] = f"HRESULT {exc.hresult}"
        rows.append(row)
        if child_id != 0:
            return
        count = accessible_property(dispatch, "accChildCount")
        row["childCount"] = count
        for child in range(1, min(count, 100) + 1):
            try:
                obj = accessible_property(dispatch, "accChild", child)
                if obj is None:
                    walk(dispatch, child, depth + 1)
                else:
                    walk(obj, 0, depth + 1)
            except pythoncom.com_error:
                walk(dispatch, child, depth + 1)
    try:
        dispatch = pythoncom.ObjectFromAddress(native.value, pythoncom.IID_IDispatch)
        walk(dispatch)
    finally:
        release(native)
    return {"desktop": desktop_name(), "hwnd": hwnd, "msaa": rows}

def desktop_name():
    user32 = C.WinDLL("user32", use_last_error=True)
    kernel32 = C.WinDLL("kernel32")
    user32.GetThreadDesktop.argtypes = [U]
    user32.GetThreadDesktop.restype = P
    user32.GetUserObjectInformationW.argtypes = [P, I, P, U, C.POINTER(U)]
    handle = user32.GetThreadDesktop(kernel32.GetCurrentThreadId())
    name = C.create_unicode_buffer(256)
    needed = U()
    if not user32.GetUserObjectInformationW(handle, 2, name, C.sizeof(name), C.byref(needed)):
        raise C.WinError(C.get_last_error())
    return name.value

def inspect(hwnd, action=None, target=None, control_type=None, value=None, expected_desktop=None):
    actual_desktop = desktop_name()
    if action and (not expected_desktop or actual_desktop != expected_desktop
                   or not actual_desktop.startswith("AxureBackgroundProbe_")):
        raise RuntimeError("Actions are restricted to this task's invisible desktop")
    before = win32gui.GetForegroundWindow()
    _, pid = win32process.GetWindowThreadProcessId(hwnd)
    if action == "close-window":
        if (control_type != 50032 or win32gui.GetWindowText(hwnd) != target
                or not win32gui.GetClassName(hwnd).startswith("WindowsForms")):
            raise RuntimeError("Only the observed test Axure window may close")
        user32 = C.WinDLL("user32", use_last_error=True)
        user32.PostMessageW.argtypes = [P, U, C.c_size_t, C.c_ssize_t]
        user32.PostMessageW.restype = I
        if not user32.PostMessageW(hwnd, 0x0010, 0, 0):
            raise C.WinError(C.get_last_error())
        return {"hwnd": hwnd, "pid": pid, "desktop": actual_desktop,
                "action": {"action": action, "notification": "WM_CLOSE", "inputInjected": False,
                           "returned": "queued; verify closure"}}
    client = P()
    clsid = GUID("E22AD333-B25F-460C-83D0-0581107395C9")
    iid = GUID(types["IUIAutomation2"][0])
    ole32.CoCreateInstance(C.byref(clsid), None, 1, C.byref(iid), C.byref(client))
    call(client, "IUIAutomation2", "put_AutoSetFocus", [I], 0)
    call(client, "IUIAutomation2", "put_ConnectionTimeout", [U], 2000)
    call(client, "IUIAutomation2", "put_TransactionTimeout", [U], 3000)
    if number(client, "IUIAutomation2", "AutoSetFocus") != 0:
        raise RuntimeError("AutoSetFocus could not be disabled")
    root = out_ptr(client, "IUIAutomation", "ElementFromHandle", [P], [P(hwnd)])
    walker = out_ptr(client, "IUIAutomation", "get_RawViewWalker")
    rows = []
    targets = []
    patterns = [("Invoke", 10000), ("Value", 10002), ("ExpandCollapse", 10005), ("Window", 10009),
                ("SelectionItem", 10010), ("Text", 10014), ("LegacyIAccessible", 10018)]
    def walk(element, depth, parent):
        if len(rows) >= 700 or depth > 24:
            raise RuntimeError("Bounded inspection limit reached")
        row = {"index": len(rows), "parent": parent, "depth": depth}
        ei = "IUIAutomationElement"
        for key in ["CurrentName", "CurrentAutomationId", "CurrentClassName", "CurrentFrameworkId"]:
            try:
                row[key.removeprefix("Current")] = string(element, ei, key)
            except OSError as exc:
                row[key] = str(exc)
        for key in ["CurrentControlType", "CurrentProcessId", "CurrentIsEnabled", "CurrentIsOffscreen"]:
            row[key.removeprefix("Current")] = number(element, ei, key)
        row["patterns"] = []
        if action and row["Name"] == target and row["ControlType"] == control_type:
            # Retain our own reference until the fresh discovery is complete.
            table = C.cast(element, C.POINTER(P))[0]
            address = C.cast(table + C.sizeof(P), C.POINTER(P))[0]
            C.WINFUNCTYPE(U, P)(address)(element)
            targets.append(P(element.value))
        for name, identifier in patterns:
            relevant = {50000: {"Invoke"}, 50004: {"Value"},
                        50011: {"Invoke", "ExpandCollapse"}, 50003: {"Value", "ExpandCollapse"}, 50032: {"Window"}}
            if name not in relevant.get(row["ControlType"], set()):
                continue
            interface = "IUIAutomation" + name + "Pattern"
            pat = pattern(element, interface, identifier)
            if not pat.value:
                continue
            row["patterns"].append(name)
            if name == "ExpandCollapse":
                row["expandState"] = number(pat, interface, "CurrentExpandCollapseState")
            if name == "Value" and not number(element, ei, "CurrentIsPassword"):
                row["value"] = string(pat, interface, "CurrentValue")
            if name == "LegacyIAccessible":
                row["legacy"] = {key: string(pat, interface, "Current" + key) for key in ["Name", "DefaultAction", "Description"]}
                row["legacy"]["role"] = number(pat, interface, "CurrentRole")
                row["legacy"]["childId"] = number(pat, interface, "CurrentChildId")
                if row["ControlType"] == 50011:
                    row["legacy"]["childProbe"] = collapsed_children(pat)
            release(pat)
        rows.append(row)
        child = out_ptr(walker, "IUIAutomationTreeWalker", "GetFirstChildElement", [P], [element])
        while child.value:
            walk(child, depth + 1, row["index"])
            following = out_ptr(walker, "IUIAutomationTreeWalker", "GetNextSiblingElement", [P], [child])
            release(child)
            child = following
    action_result = None
    try:
        walk(root, 0, None)
        if action:
            if len(targets) != 1:
                raise RuntimeError(f"Action target must be unique; got {len(targets)}")
            item = targets[0]
            if number(item, "IUIAutomationElement", "CurrentProcessId") != pid:
                raise RuntimeError("Target process differs")
            if action in ["confirm-dialog", "notify-cancel", "notify-edit-change"]:
                # A semantic dialog command, not BM_CLICK / mouse / key events.
                # Only an observed standard Save/Open dialog's IDOK is allowed.
                parent = win32gui.GetParent(hwnd)
                identifier = win32gui.GetDlgCtrlID(hwnd)
                if action == "confirm-dialog":
                    if (win32gui.GetClassName(hwnd) != "Button" or identifier != 1
                            or win32gui.GetClassName(parent) != "#32770"
                            or target not in ["保存(S)", "打开(O)"]):
                        raise RuntimeError("Not a verified file-dialog confirmation button")
                    receiver, command, control = parent, identifier, hwnd
                elif action == "notify-cancel":
                    if (win32gui.GetClassName(hwnd) != "Button" or target not in ["否(N)", "取消"]
                            or win32gui.GetClassName(parent) not in ["CtrlNotifySink", "#32770"]):
                        raise RuntimeError("Only a verified cancel/no control may use this route")
                    receiver, command, control = parent, identifier, hwnd
                else:
                    if (win32gui.GetClassName(hwnd) != "Edit" or identifier != 1001
                            or win32gui.GetClassName(parent) != "ComboBox" or target != "文件名:"):
                        raise RuntimeError("Only verified file-name edit notification is allowed")
                    receiver = win32gui.GetParent(parent)
                    command = win32gui.GetDlgCtrlID(parent) | (5 << 16) # CBN_EDITCHANGE
                    control = parent
                user32 = C.WinDLL("user32", use_last_error=True)
                user32.SendMessageTimeoutW.argtypes = [P, U, C.c_size_t, C.c_ssize_t, U, U, C.POINTER(C.c_size_t)]
                user32.SendMessageTimeoutW.restype = P
                returned = C.c_size_t()
                ok = user32.SendMessageTimeoutW(receiver, 0x0111, command, control, 2, 3000, C.byref(returned))
                action_result = {"action": action, "target": target, "notification": "WM_COMMAND",
                                 "inputInjected": False, "keyboardMouseMessages": False,
                                 "returned": "success" if ok else "unknown; reobserve, do not retry"}
                if not ok:
                    action_result["error"] = C.get_last_error()
                return {"hwnd": hwnd, "pid": pid, "desktop": actual_desktop, "action": action_result,
                        "autoSetFocus": False, "foregroundBefore": before,
                        "foregroundAfter": win32gui.GetForegroundWindow(), "elements": rows}
            routes = {"expand": ("ExpandCollapse", 10005, "Expand"),
                      "collapse": ("ExpandCollapse", 10005, "Collapse"),
                      "invoke": ("Invoke", 10000, "Invoke"),
                      "close": ("Window", 10009, "Close"),
                      "set-value": ("Value", 10002, "SetValue")}
            kind, pattern_id, method = routes[action]
            interface = "IUIAutomation" + kind + "Pattern"
            pat = pattern(item, interface, pattern_id)
            if not pat.value:
                raise RuntimeError("Requested control pattern unavailable; no fallback")
            action_result = {"action": action, "target": target, "controlType": control_type,
                             "inputInjected": False, "autoSetFocus": False}
            try:
                if action == "set-value":
                    call(pat, interface, method, [C.c_wchar_p], value)
                else:
                    call(pat, interface, method, [])
                action_result["returned"] = "success"
            except OSError as exc:
                action_result["returned"] = "unknown; reobserve, do not retry"
                action_result["error"] = str(exc)
            finally:
                release(pat)
    finally:
        for target_ptr in targets:
            release(target_ptr)
        release(walker)
        release(root)
        release(client)
    return {"hwnd": hwnd, "pid": pid, "desktop": actual_desktop, "action": action_result,
            "autoSetFocus": False, "foregroundBefore": before,
            "foregroundAfter": win32gui.GetForegroundWindow(), "elements": rows}

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--hwnd", type=int, required=True)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--action", choices=["expand", "collapse", "invoke", "set-value", "close", "close-window", "confirm-dialog", "notify-cancel", "notify-edit-change"])
    parser.add_argument("--name")
    parser.add_argument("--type", type=int)
    parser.add_argument("--value")
    parser.add_argument("--expected-desktop")
    parser.add_argument("--win32-only", action="store_true")
    parser.add_argument("--msaa-only", action="store_true")
    parser.add_argument("--parent-hwnd", type=int)
    opts = parser.parse_args()
    if opts.parent_hwnd and not win32gui.IsChild(opts.parent_hwnd, opts.hwnd):
        raise RuntimeError("Child handle is not in the verified dialog")
    if opts.msaa_only:
        result = msaa_inspect(opts.hwnd)
    elif opts.win32_only:
        rows = []
        def capture(child, _):
            rows.append({"hwnd": child, "parent": win32gui.GetParent(child),
                         "class": win32gui.GetClassName(child), "text": win32gui.GetWindowText(child),
                         "id": win32gui.GetDlgCtrlID(child), "visible": bool(win32gui.IsWindowVisible(child))})
        win32gui.EnumChildWindows(opts.hwnd, capture, None)
        result = {"desktop": desktop_name(), "hwnd": opts.hwnd, "children": rows}
    else:
        result = inspect(opts.hwnd, opts.action, opts.name, opts.type, opts.value, opts.expected_desktop)
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if opts.output:
        root = Path(__file__).resolve().parent
        output = opts.output.resolve()
        if root not in output.parents or output.exists():
            raise RuntimeError("Evidence output must be new and inside this probe directory")
        output.write_text(text, encoding="utf-8")
    print(text)
