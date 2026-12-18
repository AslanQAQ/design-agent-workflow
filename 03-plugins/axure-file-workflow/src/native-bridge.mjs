import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {prepareJob} from './native/pipeline_prepare.mjs';
import {checkCompatibility} from './compatibility.mjs';
import {NATIVE_LIMITS} from './native/limits.mjs';
import {nativeDependencies} from './native/dependencies.mjs';
const here=path.dirname(fileURLToPath(import.meta.url));
export function validateNativeInput(input){
 if(path.extname(input.path).toLowerCase()!=='.rp')throw Error('原生验证只接受 RP 工程');
 const c=checkCompatibility(input.bytes),d=input.doc;
 if(!c.passed||c.unsupported.length||d.problems.length||d.counts.danglingRefs||d.records.unparseable)throw Error('工程超出已验证的原生兼容范围');
 if(!d.pages.length||d.pages.length>NATIVE_LIMITS.pages||d.counts.masters||d.counts.dynamicPanels)throw Error('当前闭环接受 1–32 个普通页面，不接受组件或动态面板');
 if(input.bytes.length>NATIVE_LIMITS.bytes||d.counts.widgets>NATIVE_LIMITS.widgets||d.counts.actions>NATIVE_LIMITS.actions)throw Error('工程超过本次后台验收容量上限');
 const names=new Set();let links=0;
 for(const p of d.pages){
  if(!p.name||/[<>:"/\\|?*\x00-\x1f]/.test(p.name)||/[. ]$/.test(p.name)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p.name)||names.has(p.name.toLowerCase()))throw Error('页面名重复或无法安全导出');names.add(p.name.toLowerCase());
  if(p.interactions.length)throw Error('页面级交互尚未纳入此闭环');
  const labels=new Set();for(const w of p.widgets){
   if(!w.name||labels.has(w.name))throw Error('元件必须有唯一名称，才能核对原生重开结果');labels.add(w.name);
   for(const ix of w.interactions??[]){if(ix.event!=='OnClick'||ix.disabled||ix.cases.length!==1||ix.cases[0].disabled||ix.cases[0].actions.length!==1||ix.cases[0].actions[0].type!=='link'||ix.cases[0].actions[0].disabled)throw Error('目前运行时验收只接受单个内部点击跳转');links++;}
  }
 }
 if(links!==d.counts.actions)throw Error('尚有未覆盖的交互动作');return c;
}
function safeDirectory(base,name){
 const dir=path.join(base,name);if(!fs.existsSync(dir))fs.mkdirSync(dir);
 if(fs.lstatSync(dir).isSymbolicLink()||fs.realpathSync(dir)!==dir)throw Error('输出目录不能是链接');return dir;
}
export function startNativeValidation(workbench,{file,expectedSha256,allowBackgroundControls}){
 if(allowBackgroundControls!==true)throw Error('必须明确允许后台控件接口；不会自动回退到电脑控制');
 const input=workbench.read(file,{projectOnly:true});
 if(input.sha256!==expectedSha256.toLowerCase())throw Error('源文件哈希已变化');validateNativeInput(input);
 const dependencies=nativeDependencies(workbench.policy);if(!dependencies.ok)throw Error('本机依赖缺失：'+dependencies.missing.join(', ')+'；不自动安装或修改设置');
 const out=safeDirectory(workbench.root,path.basename(workbench.outputDir)),jobs=safeDirectory(out,'原生验证');
 const globalOutputs=safeDirectory(workbench.catalogRoot,'outputs'),lock=path.join(globalOutputs,'native-validation.lock');
 const jobId=randomUUID(),jobPath=path.join(jobs,jobId);let locked=false,prepared=false;
 try {
  fs.writeFileSync(lock,JSON.stringify({jobId,jobPath,startedAt:new Date().toISOString()}),{flag:'wx'});locked=true;
  const manifest=prepareJob(input.path,input.sha256,jobId,jobs,workbench.root);prepared=true;
  manifest.lock=lock;manifest.jobId=jobId;manifest.project=workbench.projectId;manifest.python=dependencies.python;manifest.dependencies=dependencies;
  fs.writeFileSync(path.join(jobPath,'job.json'),JSON.stringify(manifest,null,2));
  fs.writeFileSync(path.join(jobPath,'status.json'),JSON.stringify({jobId,status:'queued',phase:'准备启动',jobPath}),{flag:'wx'});
  const log=fs.openSync(path.join(jobPath,'worker.log'),'wx');
  const child=spawn(process.execPath,[path.join(here,'native','worker.mjs'),jobPath],{cwd:here,windowsHide:true,stdio:['ignore',log,log]});fs.closeSync(log);
  child.once('error',e=>{fs.writeFileSync(path.join(jobPath,'status.json'),JSON.stringify({jobId,status:'failed',phase:'启动失败',error:e.message}));if(fs.existsSync(lock)&&JSON.parse(fs.readFileSync(lock,'utf8')).jobId===jobId)fs.unlinkSync(lock);});child.unref();
  return {jobId,status:'queued',jobPath,sourceSha256:input.sha256,next:'get_native_validation',boundary:'后台控件打开独立副本；无鼠标键盘，不切换桌面。完成后需查看报告与截图，不能把 queued 当成验收通过。'};
 }catch(e){if(locked&&!prepared&&fs.existsSync(lock))fs.unlinkSync(lock);if(e.code==='EEXIST')throw Error('已有原生验证任务或同名输出；先读取现有状态，不并行启动');throw e;}
}
export function getNativeEnvironment(workbench){
 const lock=path.join(workbench.catalogRoot,'outputs','native-validation.lock');
 const activeJob=fs.existsSync(lock)?JSON.parse(fs.readFileSync(lock,'utf8')):null;
 return {dependencies:nativeDependencies(workbench.policy),limits:NATIVE_LIMITS,activeJob,readOnly:true,uiFallback:'forbidden',unknownDialog:'停止并保存本任务控件诊断，不盲目确认、不强杀'};
}
export function finishNativeValidation(workbench,{jobId,allowBackgroundControls}){
 if(allowBackgroundControls!==true)throw Error('需要明确允许本次后台收尾；没有鼠标键盘兜底');
 const old=getNativeValidation(workbench,{jobId});
 if(!['needs-attention','failed'].includes(old.status))throw Error('只允许收尾已停止的失败任务，不能中断运行中的任务');
 const dir=path.join(workbench.outputDir,'原生验证',jobId),manifest=JSON.parse(fs.readFileSync(path.join(dir,'job.json'),'utf8'));
 const lock=path.join(workbench.catalogRoot,'outputs','native-validation.lock');
 if(fs.existsSync(lock)&&JSON.parse(fs.readFileSync(lock,'utf8')).jobId!==jobId)throw Error('其他任务持有锁，不操作');
 const stateFile=path.join(dir,'isolated-session.json');if(!fs.existsSync(stateFile))throw Error('没有可核对的本任务会话，保留现场');
 const state=JSON.parse(fs.readFileSync(stateFile,'utf8'));
 const run=(script,timeout,args=[])=>{const r=spawnSync(manifest.python,[path.join(dir,script),...args],{cwd:dir,windowsHide:true,timeout,encoding:'utf8',maxBuffer:1024*1024});if(r.error||r.status!==0)throw Error('后台收尾未确认：'+(r.error?.message??r.stderr?.slice(-1500)));};
 if(state.status!=='closed')run('desktop_task.py',45000,['finish']);
 // Legacy tasks may lack the independent release checker. Only copy this fixed,
 // reviewed helper into the owned job directory; no command arguments are exposed.
 for(const name of ['native_policy.py','verify_cleanup.py'])if(!fs.existsSync(path.join(dir,name)))fs.copyFileSync(path.join(here,'native',name),path.join(dir,name),fs.constants.COPYFILE_EXCL);
 if(JSON.parse(fs.readFileSync(stateFile,'utf8')).status!=='closed')throw Error('开放会话未确认关闭，保留现场');
 run('verify_cleanup.py',15000);
 const check=JSON.parse(fs.readFileSync(path.join(dir,'独立退出复核.json'),'utf8'));
 const end=JSON.parse(fs.readFileSync(path.join(dir,'结束验证.json'),'utf8'));
 if(!end.closed||end.remainingWindows.length||!check.desktopReleased)throw Error('进程或桌面退出尚未证实，锁保留');
 const sha=workbench.read(manifest.source,{projectOnly:true}).sha256;
 if(sha!==manifest.sourceSha256)throw Error('原稿已变化，需核对后收尾');
 const reports=['pipeline-result.json','原生重开回读/官方回读.json','后台运行验收/运行验收.json'].map(n=>fs.existsSync(path.join(dir,n))?JSON.parse(fs.readFileSync(path.join(dir,n),'utf8')):null);
 const passed=reports[0]?.status==='native-export-passed-awaiting-render'&&reports[1]?.status==='passed'&&reports[2]?.status==='passed';
 const next={...old,status:passed?'passed':'failed',cleanupRecovered:true,cleanup:{...end,...check,independentRecheck:true},sourceUnchanged:true,cleanupError:null};
 fs.writeFileSync(path.join(dir,'status-before-cleanup-'+randomUUID()+'.json'),JSON.stringify(old,null,2),{flag:'wx'});
 const tmp=path.join(dir,'status-recovery-'+randomUUID()+'.tmp');fs.writeFileSync(tmp,JSON.stringify(next,null,2),{flag:'wx'});fs.renameSync(tmp,path.join(dir,'status.json'));
 if(fs.existsSync(lock)&&JSON.parse(fs.readFileSync(lock,'utf8')).jobId===jobId)fs.unlinkSync(lock);
 return next;
}
export function getNativeValidation(workbench,{jobId}){
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(jobId))throw Error('无效任务编号');
 const base=path.join(workbench.outputDir,'原生验证'),dir=path.join(base,jobId);
 if(fs.realpathSync(dir)!==dir)throw Error('任务目录不能是链接');
 const manifest=JSON.parse(fs.readFileSync(path.join(dir,'job.json'),'utf8'));if(manifest.job!==dir||manifest.project!==workbench.projectId)throw Error('任务不属于当前订单');
 return JSON.parse(fs.readFileSync(path.join(dir,'status.json'),'utf8'));
}
