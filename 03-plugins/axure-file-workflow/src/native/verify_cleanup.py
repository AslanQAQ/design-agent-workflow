"""Finite read-only check after the closing process has itself exited."""
import ctypes as C
from ctypes import wintypes as W
import json
from pathlib import Path
from native_policy import wait_desktop_release

root=Path(__file__).resolve().parent
state=json.loads((root/'isolated-session.json').read_text(encoding='utf-8'))
if not state['desktop'].startswith('AxureBackgroundProbe_'):raise RuntimeError('Unexpected desktop')
user32=C.WinDLL('user32',use_last_error=True)
user32.OpenDesktopW.argtypes=[W.LPCWSTR,W.DWORD,W.BOOL,W.DWORD];user32.OpenDesktopW.restype=W.HANDLE
user32.CloseDesktop.argtypes=[W.HANDLE]
def probe():
 C.set_last_error(0);handle=user32.OpenDesktopW(state['desktop'],0,False,1)
 error=C.get_last_error() if not handle else 0
 if handle:user32.CloseDesktop(handle)
 return bool(handle),error
result={'desktop':state['desktop'],**wait_desktop_release(probe,timeout=10),'readOnly':True}
(root/'独立退出复核.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(result,ensure_ascii=False))
