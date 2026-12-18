"""Finite native test job; no keyboard, mouse, focus switch, or persistent service."""
from pathlib import Path
import json
import hashlib
import uuid
import desktop_task as d

root=Path(__file__).resolve().parent
job=json.loads((root/'job.json').read_text(encoding='utf-8'))
assert Path(job['job']).resolve()==root
assert Path(job['html']).resolve()==root/'原生HTML'
steps=[]
def digest(path):return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def record(kind,result):
    steps.append({'step':kind,**result})
    (root/'pipeline-progress.json').write_text(json.dumps(steps,ensure_ascii=False,indent=2),encoding='utf-8')
def checked(result):
    if not result.get('completed') or result.get('exitCode')!=0:raise RuntimeError('Control outcome uncertain; observe before retry')
def main(result,file):
    expected=[w for w in result['windows'] if w['visible'] and w['class'].startswith('WindowsForms') and w['title']==Path(file).stem]
    dialogs=[w for w in result['windows'] if w['visible'] and w['class']=='#32770']
    if not expected or dialogs:
        diagnostic=d.diagnose_dialogs(decline_known_backup=True);record('startup-diagnosis',diagnostic)
        result={**result,'windows':diagnostic['afterWindows']}
    candidates=[w for w in result['windows'] if w['visible'] and w['class'].startswith('WindowsForms') and w['title']==Path(file).stem]
    if len(candidates)!=1:raise RuntimeError('Expected one test document window')
    other=[w for w in result['windows'] if w['visible'] and (w['class'].startswith('WindowsForms') or w['class']=='#32770')]
    if len(other)!=1:raise RuntimeError('Unexpected dialog; stopping')
    return candidates[0]['hwnd']
def menu(hwnd,heading,command):
    if (heading,command) not in [('文件(F)','保存(S)'),('发布(U)','在HTML文件中重新生成当前页面(R)')]:raise RuntimeError('Command outside allowlist')
    opened=d.probe('menu_'+uuid.uuid4().hex[:10]+'.json','expand',heading,50011,hwnd=hwnd);record('expand',opened);checked(opened)
    state=json.loads((root/'isolated-session.json').read_text(encoding='utf-8'))
    popups=[w for w in opened['windows'] if w['visible'] and w['pid']==state['axurePid'] and w['class'].startswith('WindowsForms') and not w['title'] and w['hwnd']!=hwnd]
    if len(popups)!=1:raise RuntimeError('Expected one native menu popup')
    result=d.probe('command_'+uuid.uuid4().hex[:10]+'.json','invoke',command,50011,hwnd=popups[0]['hwnd']);record(command,result);checked(result);return result

result={'status':'running'}
try:
    assert digest(job['source'])==job['sourceSha256']
    for c in job['candidates']:assert digest(root/c['name'])==c['sha256']
    file=root/job['candidates'][0]['name'];state=d.start(file);record('start',state);hwnd=main(state,file)
    for i,c in enumerate(job['candidates']):
        assert file==root/c['name']
        generated=menu(hwnd,'发布(U)','在HTML文件中重新生成当前页面(R)');hwnd=main(generated,file)
        target=Path(job['html'])/c['expectedHtml'];assert target.is_file() and target.stat().st_size>100
        saved=menu(hwnd,'文件(F)','保存(S)');hwnd=main(saved,file)
        next_file=root/job['candidates'][i+1]['name'] if i+1<len(job['candidates']) else file
        state=d.roundtrip(file,next_file);record('save-close-reopen',state)
        assert state['closed'] and state['reopened'] and state['oldPid']!=state['newPid']
        file=next_file;hwnd=main(state,file)
    assert digest(job['source'])==job['sourceSha256']
    result={'status':'native-export-passed-awaiting-render','sourceUnchanged':True,'lastSavedFile':str(file),'pages':len(job['candidates']),
            'foregroundChangedSteps':[i for i,s in enumerate(steps) if s.get('foregroundBefore')!=s.get('foregroundAfter')],
            'simulatedInput':False,'note':'Axure test process remains on its isolated desktop for official readback. Use finish after verification.'}
except Exception as e:
    result={'status':'failed','error':str(e),'diagnostics':[str(p) for p in root.glob('启动诊断_*.json')],
            'retryAllowed':False,'note':'No blind retry and no forced Axure termination. Inspect isolated-session.json and diagnostics.'}
    raise
finally:
    (root/'pipeline-result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(result,ensure_ascii=False,indent=2))
