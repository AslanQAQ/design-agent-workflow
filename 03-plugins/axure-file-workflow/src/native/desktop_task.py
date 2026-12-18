"""Temporary, non-visible desktop for this Axure test only.

Never switches desktops, injects input, modifies registry/settings, or touches
existing Axure processes. There is no service, watcher, or startup registration.
"""
import argparse
import ctypes as C
from ctypes import wintypes as W
import json
from pathlib import Path
import subprocess
import sys
import time
import uuid
import win32api
import win32con
import win32event
import win32gui
import win32process
from native_policy import backup_decline, wait_desktop_release

ROOT = Path(__file__).resolve().parent
STATE = ROOT / "isolated-session.json"
_job=json.loads((ROOT/'job.json').read_text(encoding='utf-8')) if (ROOT/'job.json').exists() else {}
AXURE = _job.get('dependencies',{}).get('axure')
if not AXURE or not Path(AXURE).is_absolute() or not Path(AXURE).is_file():
    raise RuntimeError('Supply an absolute path to the installed Axure application')
user32 = C.WinDLL("user32", use_last_error=True)
user32.CreateDesktopW.argtypes = [W.LPCWSTR, W.LPCWSTR, C.c_void_p, W.DWORD, W.DWORD, C.c_void_p]
user32.CreateDesktopW.restype = W.HANDLE
user32.OpenDesktopW.argtypes = [W.LPCWSTR, W.DWORD, W.BOOL, W.DWORD]
user32.OpenDesktopW.restype = W.HANDLE
user32.CloseDesktop.argtypes = [W.HANDLE]
user32.CloseDesktop.restype = W.BOOL
ENUM = C.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)
user32.EnumDesktopWindows.argtypes = [W.HANDLE, ENUM, W.LPARAM]
user32.EnumDesktopWindows.restype = W.BOOL

def windows(desktop):
    rows = []
    @ENUM
    def callback(hwnd, _):
        try:
            _, pid = win32process.GetWindowThreadProcessId(hwnd)
            rows.append({"hwnd": hwnd, "pid": pid, "title": win32gui.GetWindowText(hwnd),
                         "class": win32gui.GetClassName(hwnd), "visible": bool(win32gui.IsWindowVisible(hwnd))})
        except Exception:
            pass
        return True
    C.set_last_error(0)
    if not user32.EnumDesktopWindows(desktop, callback, 0) and C.get_last_error():
        raise C.WinError(C.get_last_error())
    return rows

def spawn(executable, args, desktop):
    si = win32process.STARTUPINFO()
    si.lpDesktop = "winsta0\\" + desktop
    si.dwFlags = win32con.STARTF_USESHOWWINDOW
    si.wShowWindow = win32con.SW_SHOWNOACTIVATE
    command = subprocess.list2cmdline([executable, *args])
    return win32process.CreateProcess(executable, command, None, None, False,
                                     win32con.CREATE_NO_WINDOW, None, str(ROOT), si)


def diagnose_dialogs(decline_known_backup=False):
    """Inspect only our isolated desktop/process. One exact, harmless No is allowed."""
    state=json.loads(STATE.read_text(encoding='utf-8'))
    if not state['desktop'].startswith('AxureBackgroundProbe_'):raise RuntimeError('Unexpected desktop')
    desktop=user32.OpenDesktopW(state['desktop'],0,False,win32con.GENERIC_ALL)
    if not desktop:raise C.WinError(C.get_last_error())
    report={'windows':[],'declinedBackupList':False,'inputInjected':False}
    try:
        dialogs=[w for w in windows(desktop) if w['pid']==state['axurePid'] and w['visible'] and w['class']=='#32770']
        for dialog in dialogs:
            children=[]
            def child(hwnd,_):
                _,pid=win32process.GetWindowThreadProcessId(hwnd)
                if pid!=state['axurePid']:raise RuntimeError('Child PID mismatch')
                children.append({'hwnd':hwnd,'parent':win32gui.GetParent(hwnd),'class':win32gui.GetClassName(hwnd),
                    'text':win32gui.GetWindowText(hwnd),'id':win32gui.GetDlgCtrlID(hwnd),'visible':bool(win32gui.IsWindowVisible(hwnd))})
            win32gui.EnumChildWindows(dialog['hwnd'],child,None)
            report['windows'].append({**dialog,'children':children})
            button=backup_decline(children)
            if decline_known_backup and len(dialogs)==1 and dialog['title']=='Warning' and button:
                if button['parent']!=dialog['hwnd']:raise RuntimeError('Unexpected backup button parent')
                # Semantic IDNO notification; never keyboard/mouse messages, never
                # delete a backup or touch the user's existing Axure process.
                user32.SendMessageTimeoutW.argtypes=[W.HWND,W.UINT,C.c_size_t,C.c_ssize_t,W.UINT,W.UINT,C.POINTER(C.c_size_t)]
                user32.SendMessageTimeoutW.restype=W.HANDLE
                returned=C.c_size_t()
                ok=user32.SendMessageTimeoutW(dialog['hwnd'],0x0111,7,button['hwnd'],2,3000,C.byref(returned))
                if not ok:raise RuntimeError('Backup-list decline outcome unknown; no retry')
                report['declinedBackupList']=True
        if report['declinedBackupList']:
            for _ in range(40):
                visible=[w for w in windows(desktop) if w['pid']==state['axurePid'] and w['visible']]
                if any(w['title']==Path(state['file']).stem for w in visible) and not any(w['class']=='#32770' for w in visible):break
                time.sleep(.25)
        report['afterWindows']=windows(desktop)
        return report
    finally:
        user32.CloseDesktop(desktop)
        (ROOT/('启动诊断_'+uuid.uuid4().hex[:8]+'.json')).write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')

def start(file):
    if STATE.exists():
        raise RuntimeError("Existing test session must be inspected/closed before another start")
    file = Path(file).resolve()
    if ROOT not in file.parents or not file.is_file() or file.suffix != ".rp":
        raise RuntimeError("Only this test directory's RP copy can be launched")
    name = "AxureBackgroundProbe_" + uuid.uuid4().hex[:12]
    before = win32gui.GetForegroundWindow()
    desktop = user32.CreateDesktopW(name, None, None, 0, win32con.GENERIC_ALL, None)
    if not desktop:
        raise C.WinError(C.get_last_error())
    try:
        process, thread, pid, tid = spawn(AXURE, [str(file)], name)
        thread.Close()
        result = {"desktop": name, "axurePid": pid, "file": str(file), "foregroundBefore": before,
                  "switchedDesktop": False, "inputInjected": False}
        STATE.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        for _ in range(40):
            found = [w for w in windows(desktop) if w["pid"] == pid and w["visible"]
                     and w["class"].startswith("WindowsForms") and w["title"] == file.stem]
            if found:
                break
            time.sleep(0.25)
        result["windows"] = windows(desktop)
        result["foregroundAfter"] = win32gui.GetForegroundWindow()
        STATE.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        process.Close()
        return result
    finally:
        user32.CloseDesktop(desktop)

def probe(output, action=None, name=None, control_type=None, value=None, hwnd=None, win32_only=False, child_hwnd=None, msaa_only=False):
    state = json.loads(STATE.read_text(encoding="utf-8"))
    desktop = user32.OpenDesktopW(state["desktop"], 0, False, win32con.GENERIC_ALL)
    if not desktop:
        raise C.WinError(C.get_last_error())
    try:
        found = [w for w in windows(desktop) if w["pid"] == state["axurePid"] and w["visible"]
                 and (w["hwnd"] == hwnd if hwnd else w["class"].startswith("WindowsForms"))]
        if len(found) != 1:
            return {"error": "Need one target window", "windows": windows(desktop)}
        output = ROOT / output
        if ROOT not in output.resolve().parents or output.exists():
            raise RuntimeError("Output must be new and inside the test directory")
        before = win32gui.GetForegroundWindow()
        args = [str(ROOT / "uia_probe.py"), "--hwnd", str(child_hwnd or found[0]["hwnd"]), "--output", str(output)]
        if child_hwnd:
            args.extend(["--parent-hwnd", str(found[0]["hwnd"])])
        if win32_only:
            args.append("--win32-only")
        if msaa_only:
            args.append("--msaa-only")
        if action:
            args.extend(["--action", action, "--name", name, "--type", str(control_type),
                         "--expected-desktop", state["desktop"]])
            if value is not None:
                args.extend(["--value", value])
        process, thread, pid, tid = spawn(sys.executable, args, state["desktop"])
        thread.Close()
        status = win32event.WaitForSingleObject(process, 20000)
        if action and status == win32event.WAIT_OBJECT_0:
            time.sleep(0.3)
        result = {"probePid": pid, "completed": status == win32event.WAIT_OBJECT_0,
                  "foregroundBefore": before, "foregroundAfter": win32gui.GetForegroundWindow(),
                  "outputExists": output.exists(), "windows": windows(desktop)}
        if result["completed"]:
            result["exitCode"] = win32process.GetExitCodeProcess(process)
        else:
            # This is our probe child, never Axure or another user's process.
            win32process.TerminateProcess(process, 124)
            result["probeTerminatedOnTimeout"] = True
        process.Close()
        return result
    finally:
        user32.CloseDesktop(desktop)

def roundtrip(file, reopen_file=None):
    file = Path(file).resolve()
    if ROOT not in file.parents or not file.is_file():
        raise RuntimeError("Only a saved file in this test directory may be reopened")
    reopen_file = Path(reopen_file).resolve() if reopen_file else file
    if ROOT not in reopen_file.parents or not reopen_file.is_file() or reopen_file.suffix != ".rp":
        raise RuntimeError("Reopen target must be this test directory's RP file")
    state = json.loads(STATE.read_text(encoding="utf-8"))
    before = win32gui.GetForegroundWindow()
    desktop = user32.OpenDesktopW(state["desktop"], 0, False, win32con.GENERIC_ALL)
    if not desktop:
        raise C.WinError(C.get_last_error())
    try:
        candidates = [w for w in windows(desktop) if w["pid"] == state["axurePid"] and w["visible"]
                      and (w["class"].startswith("WindowsForms") or w["class"] == "#32770")]
        if len(candidates) != 1 or candidates[0]["title"] != file.stem:
            raise RuntimeError(f"Unexpected test window state: {candidates}")
        old = win32api.OpenProcess(win32con.SYNCHRONIZE | win32con.PROCESS_QUERY_INFORMATION, False, state["axurePid"])
        result = probe("roundtrip_close_" + str(state["axurePid"]) + "_" + uuid.uuid4().hex[:6] + ".json", "close-window", file.stem, 50032,
                       hwnd=candidates[0]["hwnd"])
        if not result.get("completed") or result.get("exitCode") != 0:
            raise RuntimeError("Close command uncertain; no reopen")
        closed = win32event.WaitForSingleObject(old, 10000) == win32event.WAIT_OBJECT_0
        old.Close()
        if not closed:
            return {"closed": False, "windows": windows(desktop), "foregroundBefore": before,
                    "foregroundAfter": win32gui.GetForegroundWindow()}
        process, thread, pid, tid = spawn(AXURE, [str(reopen_file)], state["desktop"])
        thread.Close()
        previous_pid = state["axurePid"]
        state["axurePid"] = pid
        state["file"] = str(reopen_file)
        STATE.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
        for _ in range(40):
            ready = [w for w in windows(desktop) if w["pid"] == pid and w["visible"]
                     and w["class"].startswith("WindowsForms") and w["title"] == reopen_file.stem]
            if ready:
                break
            time.sleep(0.25)
        process.Close()
        result = {"closed": True, "oldPid": previous_pid, "newPid": pid, "reopened": bool(ready),
                  "windows": windows(desktop), "closedFile": str(file), "file": str(reopen_file), "foregroundBefore": before,
                  "foregroundAfter": win32gui.GetForegroundWindow()}
        (ROOT / ("roundtrip_result_" + str(previous_pid) + ".json")).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        return result
    finally:
        user32.CloseDesktop(desktop)

def finish():
    state = json.loads(STATE.read_text(encoding="utf-8"))
    file = Path(state["file"]).resolve()
    if ROOT not in file.parents or not file.is_file() or not state["desktop"].startswith("AxureBackgroundProbe_"):
        raise RuntimeError("Unexpected test session")
    before = win32gui.GetForegroundWindow()
    desktop = user32.OpenDesktopW(state["desktop"], 0, False, win32con.GENERIC_ALL)
    if not desktop:
        raise C.WinError(C.get_last_error())
    try:
        candidates = [w for w in windows(desktop) if w["pid"] == state["axurePid"] and w["visible"]
                      and (w["class"].startswith("WindowsForms") or w["class"] == "#32770")]
        if len(candidates) != 1 or candidates[0]["title"] != file.stem:
            raise RuntimeError(f"Unexpected test window state: {candidates}")
        process = win32api.OpenProcess(win32con.SYNCHRONIZE | win32con.PROCESS_QUERY_INFORMATION, False, state["axurePid"])
        try:
            command = probe("finish_close_" + uuid.uuid4().hex[:8] + ".json", "close-window", file.stem, 50032, hwnd=candidates[0]["hwnd"])
            closed = command.get("completed") and command.get("exitCode") == 0 and win32event.WaitForSingleObject(process, 10000) == win32event.WAIT_OBJECT_0
        finally:
            process.Close()
        result = {"closed": bool(closed), "pid": state["axurePid"], "desktop": state["desktop"],
                  "foregroundBefore": before, "foregroundAfter": win32gui.GetForegroundWindow(), "remainingWindows": windows(desktop)}
    finally:
        user32.CloseDesktop(desktop)
    def released():
        C.set_last_error(0)
        check=user32.OpenDesktopW(state['desktop'],0,False,win32con.DESKTOP_READOBJECTS)
        error=C.get_last_error() if not check else 0
        if check:user32.CloseDesktop(check)
        return bool(check),error
    result.update(wait_desktop_release(released))
    (ROOT / "结束验证.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    if result["closed"]:
        state["status"] = "closed"
        STATE.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    return result

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("finish")
    sub.add_parser("start").add_argument("file")
    roundtrip_parser = sub.add_parser("roundtrip")
    roundtrip_parser.add_argument("file")
    roundtrip_parser.add_argument("--reopen-file")
    probe_parser = sub.add_parser("probe")
    probe_parser.add_argument("output")
    probe_parser.add_argument("--hwnd", type=int)
    probe_parser.add_argument("--action", choices=["expand", "collapse", "invoke", "set-value", "close", "close-window", "confirm-dialog", "notify-cancel", "notify-edit-change"])
    probe_parser.add_argument("--name")
    probe_parser.add_argument("--type", type=int)
    probe_parser.add_argument("--value")
    probe_parser.add_argument("--win32-only", action="store_true")
    probe_parser.add_argument("--child-hwnd", type=int)
    probe_parser.add_argument("--msaa-only", action="store_true")
    opts = parser.parse_args()
    # The subcommand and pattern action have separate destinations.
    if opts.command == "finish":
        result = finish()
    elif opts.command == "start":
        result = start(opts.file)
    elif opts.command == "roundtrip":
        result = roundtrip(opts.file, opts.reopen_file)
    else:
        result = probe(opts.output, opts.action, opts.name, opts.type, opts.value, opts.hwnd, opts.win32_only, opts.child_hwnd, opts.msaa_only)
    print(json.dumps(result, ensure_ascii=False, indent=2))
