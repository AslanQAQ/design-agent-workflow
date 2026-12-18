"""Read-only Adobe window diagnostics. No focus, clicks, keystrokes or ValuePattern."""
import ctypes
from ctypes import wintypes
import json
from pathlib import Path
import re
import subprocess
import sys
import win32gui
import win32process

APPS = {'photoshop': 'photoshop.exe', 'illustrator': 'illustrator.exe'}
SENSITIVE = re.compile(r'password|sign.?in|adobe.?id|license.?key|activation|登录|密码|密钥|激活', re.I)


def process_info(pid):
    k = ctypes.WinDLL('kernel32', use_last_error=True)
    k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    k.OpenProcess.restype = wintypes.HANDLE
    k.CloseHandle.argtypes = [wintypes.HANDLE]
    k.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    k.GetProcessTimes.argtypes = [wintypes.HANDLE] + [ctypes.POINTER(wintypes.FILETIME)] * 4
    handle = k.OpenProcess(0x1000, False, pid)
    if not handle:
        return None
    try:
        size = wintypes.DWORD(32768)
        text = ctypes.create_unicode_buffer(size.value)
        if not k.QueryFullProcessImageNameW(handle, 0, text, ctypes.byref(size)):
            return None
        times = [wintypes.FILETIME() for _ in range(4)]
        if not k.GetProcessTimes(handle, *[ctypes.byref(x) for x in times]):
            return None
        created = (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime
        return {'pid': pid, 'executable': Path(text.value).name.lower(), 'instance': str(pid) + ':' + str(created)}
    finally:
        k.CloseHandle(handle)


def windows(application):
    if application not in APPS:
        raise ValueError('Only Photoshop and Illustrator are supported')
    out, processes = [], {}
    def visit(hwnd, _):
        try:
            _, pid = win32process.GetWindowThreadProcessId(hwnd)
            if pid not in processes:
                processes[pid] = process_info(pid)
            info = processes[pid]
            if not info or info['executable'] != APPS[application]:
                return True
            owner = win32gui.GetWindow(hwnd, 4)
            out.append({**info, 'handle': hwnd, 'owner': owner,
                'visible': bool(win32gui.IsWindowVisible(hwnd)), 'enabled': bool(win32gui.IsWindowEnabled(hwnd)),
                'class': win32gui.GetClassName(hwnd), 'title': win32gui.GetWindowText(hwnd)[:500],
                'ownerDisabled': bool(owner and not win32gui.IsWindowEnabled(owner))})
        except Exception:
            pass
        return True
    win32gui.EnumWindows(visit, None)
    return out


def instance(application='photoshop'):
    values = {x['instance'] for x in windows(application)}
    if len(values) != 1:
        raise RuntimeError('Cannot identify exactly one ' + application + ' process; no document bound')
    return next(iter(values))


def classify(title, texts, buttons):
    text = '\n'.join([title] + texts + buttons)
    category, action = 'unknown', 'Read the exact prompt before deciding; do not confirm blindly'
    if SENSITIVE.search(text):
        category, action = 'account_or_permission', 'User action required; credential fields are not read'
    elif re.search(r'overwrite|already exists|replace.*file|覆盖|文件已存在|替换.*文件', text, re.I):
        category, action = 'overwrite', 'Preserve the existing file; choose a new version path'
    elif re.search(r'recover|discard|save changes|恢复|丢弃|保存更改', text, re.I):
        category, action = 'save_or_recovery', 'Preserve unsaved/recovery content; establish the correct version first'
    elif re.search(r'non[- ]?latin|非拉丁', text, re.I) and re.search(r'file|name|文件|名称', text, re.I):
        category, action = 'non_latin_export_path', 'Use the ASCII-staged export_raster route for the next export; inspect this operation before retrying'
    elif re.search(r'reflow|text layout|文字布局|文本布局', text, re.I):
        category, action = 'text_layout_update', 'Compare layout changes, preserve the original, then save any accepted update as a new version'
    elif re.search(r'SVG.*Tiny|clipping mask|剪切蒙版|剪切遮罩', text, re.I):
        category, action = 'vector_import_compatibility', 'Do not accept lost structure; use the verified original AI/PDF vector source'
    elif re.search(r'missing.*font|font.*missing|缺失.*字体|缺少.*字体', text, re.I):
        category, action = 'missing_fonts', 'Identify required fonts; no unapproved replacement or installation'
    elif re.search(r'profile.*mismatch|color profile|色彩配置|颜色配置', text, re.I):
        category, action = 'color_profile', 'Apply only the agreed document/output color policy; otherwise retain the source'
    elif (re.search(r'format|saving|save|格式|保存|存储|存儲|储存|儲存', text, re.I)
          and re.search(r'(?:some|certain|image|document|layer|channel).*?(?:information|data|features|layers|channels).*?(?:lost|discard)|(?:information|data|features).*?(?:lost|discard)|(?:信息|資訊|资料|資料|数据|數據|图层|圖層|通道).*?(?:丢失|丟失|损失|損失|丧失|喪失)|(?:丢失|丟失|损失|損失|丧失|喪失).*?(?:信息|資訊|数据|數據|图层|圖層)', text, re.I | re.S)):
        category, action = 'image_format_information_loss', 'Inspect this operation and preserve the layered original; use export_preview on a temporary composite with explicit format, color and JPEG background decisions. Do not auto-confirm or resubmit a blocked save'
    return {'category': category, 'recommendedNextStep': action, 'automaticDismissal': False}


def uia_text(hwnd):
    # The child is finite and read-only. A stuck accessibility provider cannot block
    # the native drawing worker. No .ps1 file or permanent service is created.
    script = r'''
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new(HANDLE_VALUE))
$q=New-Object System.Collections.Queue
$q.Enqueue(@($root,0)); $texts=@(); $buttons=@(); $count=0
$walker=[System.Windows.Automation.TreeWalker]::ControlViewWalker
while($q.Count -gt 0 -and $count -lt 100){
 $item=$q.Dequeue(); $node=$item[0]; $depth=[int]$item[1]; $count++
 $c=$node.Current; $kind=$c.ControlType.ProgrammaticName
 if(-not $c.IsPassword -and $kind -in @('ControlType.Text','ControlType.Button','ControlType.CheckBox')){
  $s=[string]$c.Name; if($s.Length -gt 600){$s=$s.Substring(0,600)}
  if($s){if($kind -eq 'ControlType.Button'){$buttons+=$s}else{$texts+=$s}}
 }
 if($depth -lt 4 -and $kind -notin @('ControlType.Edit','ControlType.Document')){
  $child=$walker.GetFirstChild($node); $n=0
  while($child -and $n -lt 40){$q.Enqueue(@($child,$depth+1));$child=$walker.GetNextSibling($child);$n++}
 }
}
@{texts=@($texts | Select-Object -Unique);buttons=@($buttons | Select-Object -Unique)} | ConvertTo-Json -Compress
'''.replace('HANDLE_VALUE', str(int(hwnd)))
    try:
        result = subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script],
            capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=4,
            creationflags=subprocess.CREATE_NO_WINDOW)
        if result.returncode != 0:
            return {'texts': [], 'buttons': [], 'readError': 'Accessibility text unavailable'}
        return json.loads(result.stdout.strip())
    except (subprocess.TimeoutExpired, ValueError):
        return {'texts': [], 'buttons': [], 'readError': 'Accessibility read timed out or returned invalid data'}


def diagnose(application):
    all_windows = windows(application)
    candidates = [x for x in all_windows if x['visible'] and (x['class'] == '#32770' or x['ownerDisabled'])][:8]
    result = []
    for window in candidates:
        if SENSITIVE.search(window['title']):
            content = {'texts': [], 'buttons': [], 'contentOmitted': True}
        else:
            content = uia_text(window['handle'])
        classification = classify(window['title'], content.get('texts', []), content.get('buttons', []))
        if classification['category'] == 'account_or_permission':
            window = dict(window, title='Account or permission prompt; content omitted')
            content = {'texts': [], 'buttons': [], 'contentOmitted': True}
        result.append({**window, **content, **classification})
    foreground = win32gui.GetForegroundWindow()
    return {'ok': True, 'application': application, 'readOnly': True,
        'applicationInstances': sorted({x['instance'] for x in all_windows}),
        'foregroundApplication': any(x['handle'] == foreground for x in all_windows),
        'dialogs': result, 'coverage': 'Visible standard modal or disabled-owner windows; custom/unexposed dialogs may not be readable',
        'noDialogDoesNotProveIdle': True}


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    try:
        print(json.dumps(diagnose(sys.argv[1]), ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({'ok': False, 'error': str(exc)}, ensure_ascii=False))
        sys.exit(1)
