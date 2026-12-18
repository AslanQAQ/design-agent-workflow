"""Session-scoped STA COM bridge; never quits Photoshop or discards documents."""
import contextlib
import ctypes
from ctypes import wintypes
import json
from pathlib import Path
import sys
import uuid
import time
import winreg
import pythoncom
import win32com.client
import win32gui
import win32process
from dialogs import instance
from preview import export_preview

APP = None
TOKENS = {}
SNAPSHOTS = {}
RUNTIME = Path(__file__).with_name('runtime.jsx').read_text(encoding='utf-8')
KERNEL = ctypes.WinDLL('kernel32', use_last_error=True)
KERNEL.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
KERNEL.CreateMutexW.restype = wintypes.HANDLE
KERNEL.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
KERNEL.WaitForSingleObject.restype = wintypes.DWORD
KERNEL.ReleaseMutex.argtypes = [wintypes.HANDLE]
KERNEL.CloseHandle.argtypes = [wintypes.HANDLE]


@contextlib.contextmanager
def lock():
    handle = KERNEL.CreateMutexW(None, False, 'Local\\CodexPhotoshopNativeCommand')
    if not handle:
        raise OSError('Unable to acquire Photoshop command mutex')
    acquired = False
    try:
        if KERNEL.WaitForSingleObject(handle, 0) not in (0, 0x80):
            raise RuntimeError('Photoshop busy in another plugin call; nothing started')
        acquired = True
        yield
    finally:
        if acquired:
            KERNEL.ReleaseMutex(handle)
        KERNEL.CloseHandle(handle)


def path(value, suffixes=None, output=False):
    if not isinstance(value, str) or not Path(value).is_absolute():
        raise ValueError('Full local file path required')
    p = Path(value).resolve()
    if str(p).startswith('\\\\'):
        raise ValueError('Network paths are not supported')
    if suffixes and p.suffix.lower() not in suffixes:
        raise ValueError('Unexpected file extension')
    if output:
        if p.exists():
            raise ValueError('Output already exists; use a new version path')
        if not p.parent.is_dir():
            raise ValueError('Output directory must already exist')
    return p


def selector(value):
    if value in TOKENS:
        token=TOKENS[value]
        if token['instance'] != instance():
            TOKENS.clear()
            SNAPSHOTS.clear()
            raise RuntimeError('Application instance changed; list documents and rebind explicitly')
        return {'id': token['id']}
    return {'path': str(path(value))}


def js(body):
    if APP is None:
        raise RuntimeError('Call start_connection first')
    raw = APP.DoJavaScript('(function(){' + RUNTIME + '\n' + body + '\n})();')
    return json.loads(raw)


def foreground_photoshop():
    """Read process identity only. Never change focus or inject input."""
    hwnd=win32gui.GetForegroundWindow()
    if not hwnd:return False
    _,pid=win32process.GetWindowThreadProcessId(hwnd)
    kernel=ctypes.WinDLL('kernel32',use_last_error=True)
    kernel.OpenProcess.argtypes=[wintypes.DWORD,wintypes.BOOL,wintypes.DWORD]
    kernel.OpenProcess.restype=wintypes.HANDLE
    kernel.QueryFullProcessImageNameW.argtypes=[wintypes.HANDLE,wintypes.DWORD,wintypes.LPWSTR,ctypes.POINTER(wintypes.DWORD)]
    handle=kernel.OpenProcess(0x1000,False,pid)
    if not handle:raise RuntimeError('Cannot verify foreground ownership; no document command started')
    try:
        size=wintypes.DWORD(32768);buffer=ctypes.create_unicode_buffer(size.value)
        if not kernel.QueryFullProcessImageNameW(handle,0,buffer,ctypes.byref(size)):
            raise RuntimeError('Cannot verify foreground ownership; no document command started')
        return Path(buffer.value).name.lower()=='photoshop.exe'
    finally:KERNEL.CloseHandle(handle)


def targeted(header, body):
    # DOM and Action Manager operations may require an active document. Restore the
    # previously active document, including when the script throws.
    return js('var previous=app.documents.length?app.activeDocument:null;try{'+header+
        'app.activeDocument=doc;'+body+'}finally{if(previous){try{app.activeDocument=previous;}catch(ignore){}}}')


def use(doc):
    return 'var doc=pick(' + json.dumps(selector(doc)) + ');'


def execute(req):
    global APP
    name, a = req['name'], req['args']
    if name == 'health_check':
        try:
            with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, 'Photoshop.Application\\CLSID'):
                registered = True
        except FileNotFoundError:
            registered = False
        # GetActiveObject never launches the application.
        try:
            live = win32com.client.GetActiveObject('Photoshop.Application')
            return {'ok': True, 'registered': registered, 'running': True, 'liveComChecked': True,
                    'version': str(live.Version), 'documents': int(live.Documents.Count)}
        except pythoncom.com_error as exc:
            return {'ok': True, 'registered': registered, 'running': None, 'liveComChecked': False,
                    'message': 'No accessible active instance; not started', 'hresult': exc.hresult}
    if name == 'start_connection':
        if APP is not None:
            try:
                str(APP.Version)
            except pythoncom.com_error:
                # An application restart invalidates both the COM handle and the
                # unsaved-document IDs from that process. Never reuse either.
                APP=None
                TOKENS.clear()
                SNAPSHOTS.clear()
        if APP is None:
            try:
                APP = win32com.client.GetActiveObject('Photoshop.Application')
            except pythoncom.com_error:
                if a.get('allow_launch') is not True:
                    raise RuntimeError('No accessible Photoshop instance; not launched. Explicit allow_launch required.')
                APP = win32com.client.Dispatch('Photoshop.Application')
        return js("return encode({ok:true,version:app.version,documents:app.documents.length});")
    if APP is None:
        raise RuntimeError('Call start_connection first')
    if name == 'list_documents':
        app_instance=instance()
        result=js('var rows=[];for(var i=0;i<app.documents.length;i++)rows.push(identity(app.documents[i]));return encode({ok:true,documents:rows});')
        if instance()!=app_instance:raise RuntimeError('Application changed during listing')
        SNAPSHOTS.clear()
        for item in result['documents']:
            key=uuid.uuid4().hex
            SNAPSHOTS[key]={'instance':app_instance,'document':item,'time':time.monotonic()}
            item['recovery_id']=key
        result['application_instance']=app_instance
        return result
    if name == 'recover_document':
        entry=SNAPSHOTS.get(a['recovery_id'])
        if not entry or time.monotonic()-entry['time']>300:
            raise RuntimeError('Recovery snapshot expired; list documents again')
        if instance()!=entry['instance']:
            raise RuntimeError('Application instance changed; no binding created')
        expected=entry['document']
        result=js('var d=pick({id:'+str(expected['id'])+'});return encode({ok:true,document:identity(d)});')
        fields=('id','name','path','widthPx','heightPx','resolution','mode')
        if any(result['document'].get(k)!=expected.get(k) for k in fields) or instance()!=entry['instance']:
            raise RuntimeError('Document identity changed; no binding created')
        token='recovered:'+req['session']+':'+uuid.uuid4().hex
        TOKENS[token]={'id':expected['id'],'instance':entry['instance']}
        result['document_token']=token
        result['modified']=False
        return result
    if name != 'inspect_document' and foreground_photoshop():
        raise RuntimeError('Photoshop is in foreground; no document command started. Continue when it is not being used.')
    if name == 'create_document':
        w,h,res = a['width_px'], a['height_px'], a.get('resolution',72)
        if not (isinstance(w,int) and isinstance(h,int) and 1<=w<=10000 and 1<=h<=10000 and w*h<=25000000 and 1<=res<=1200):
            raise ValueError('Invalid dimensions: up to 25 million pixels, 10000 per side, 1-1200 ppi')
        title = a.get('name','Photoshop work')
        if not isinstance(title,str) or not title.strip():
            raise ValueError('Document name is required')
        app_instance=instance()
        result = js('var d=app.documents.add(UnitValue('+str(w)+',"px"),UnitValue('+str(h)+',"px"),'+str(res)+','+json.dumps(title)+',NewDocumentMode.RGB,DocumentFill.TRANSPARENT);return encode({ok:true,document:describe(d)});')
        if instance()!=app_instance:raise RuntimeError('Application instance changed during creation; inspect before retrying')
        token='new:'+req['session']+':'+uuid.uuid4().hex
        TOKENS[token]={'id':result['document']['id'],'instance':app_instance}
        result['document_token']=token
        return result
    if name == 'open_document':
        p=path(a['path'])
        if not p.is_file():
            raise ValueError('Input file not found')
        return js('var p='+json.dumps(str(p))+';var d=null;for(var i=0;i<app.documents.length;i++){if(samePath(pathOf(app.documents[i]),p))d=app.documents[i];}var reused=!!d;if(!d)d=app.open(File(p));return encode({ok:true,reused:reused,document:describe(d)});')
    header=use(a['document'])
    if name == 'inspect_document':
        return js(header+'return encode({ok:true,document:describe(doc)});')
    if name == 'run_script':
        code=a['code']
        if not isinstance(code,str) or len(code)>200000:
            raise ValueError('Script must be a string of at most 200000 characters')
        body='var data='+json.dumps(a.get('data',{}))+';var result=null;\n'+code+'\n;return encode({ok:true,result:result,document:describe(doc)});'
        try:
            return targeted(header,body)
        except Exception as exc:
            raise RuntimeError('Script failed; partial changes may remain in the specified document. Inspect before retrying. '+str(exc)) from exc
    if name == 'save_document':
        p=path(a['output_path'],{'.psd'},output=True)
        return targeted(header,'var f=File('+json.dumps(str(p))+');if(f.exists)throw Error("Output exists");var opt=new PhotoshopSaveOptions();opt.layers=true;opt.embedColorProfile=true;doc.saveAs(f,opt,false,Extension.LOWERCASE);return encode({ok:true,document:describe(doc)});')
    if name == 'export_preview':
        p=path(a['output_path'],{'.png','.jpg','.jpeg'},output=True)
        return export_preview(a,p,targeted,header)
    if name == 'close_document':
        return js(header+'if(!doc.saved)throw Error("Unsaved document: refusing to close");var id=doc.id;doc.close(SaveOptions.DONOTSAVECHANGES);return encode({ok:true,closedId:id});')
    raise ValueError('Unknown operation')


def main():
    sys.stdin.reconfigure(encoding='utf-8')
    sys.stdout.reconfigure(encoding='utf-8')
    pythoncom.CoInitialize()
    try:
        for line in sys.stdin:
            req={}
            try:
                req=json.loads(line)
                with lock():
                    result=execute(req)
            except Exception as exc:
                result={'ok':False,'error':str(exc)}
            print(json.dumps({'request_id':req.get('request_id'),'result':result},ensure_ascii=False),flush=True)
    finally:
        pythoncom.CoUninitialize()


if __name__=='__main__':
    main()
