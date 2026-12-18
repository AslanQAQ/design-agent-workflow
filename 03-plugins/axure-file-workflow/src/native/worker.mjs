import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=fs.realpathSync(process.argv[2]),job=JSON.parse(fs.readFileSync(path.join(root,'job.json'),'utf8'));
assert.equal(root,job.job);assert.equal(JSON.parse(fs.readFileSync(job.lock,'utf8')).jobId,job.jobId);
const status={jobId:job.jobId,jobPath:root,status:'running',phase:'原生保存重开与导出',startedAt:new Date().toISOString(),operatingSystemInput:false};
let checksPassed=false;
const save=()=>{const temp=path.join(root,'status.tmp');fs.writeFileSync(temp,JSON.stringify(status,null,2));fs.renameSync(temp,path.join(root,'status.json'));};
function run(exe,args,timeout){const r=spawnSync(exe,args,{cwd:root,windowsHide:true,encoding:'utf8',timeout,maxBuffer:2*1024*1024});if(r.stdout)process.stdout.write(r.stdout);if(r.stderr)process.stderr.write(r.stderr);if(r.error||r.status!==0)throw Error(r.error?.message??`${path.basename(args[0])} 退出码 ${r.status}: ${(r.stderr??'').slice(-1800)}`);}
try {
 save();run(job.python,[path.join(root,'pipeline_run.py')],Math.min(1800000,45000*(job.candidates.length+1)));
 status.phase='官方接口回读与原生渲染';save();run(process.execPath,[path.join(import.meta.dirname,'pipeline_readback.mjs'),root],Math.min(900000,30000*(job.candidates.length+1)));
 status.phase='后台运行与跳转验证';save();run(process.execPath,[path.join(import.meta.dirname,'pipeline_runtime.mjs'),root],Math.min(1800000,60000+job.candidates.length*4000+job.sourceCounts.actions*8000));
 const native=JSON.parse(fs.readFileSync(path.join(root,'pipeline-result.json'),'utf8'));
 const readback=JSON.parse(fs.readFileSync(path.join(root,'原生重开回读','官方回读.json'),'utf8'));
 const runtime=JSON.parse(fs.readFileSync(path.join(root,'后台运行验收','运行验收.json'),'utf8'));
 assert.equal(readback.status,'passed');assert.equal(runtime.status,'passed');assert.equal(native.status,'native-export-passed-awaiting-render');
 checksPassed=true;status.results={nativeFile:native.lastSavedFile,html:job.html,pages:job.candidates.length,widgets:job.sourceCounts.widgets,navigation:runtime.events.length,nativeScreens:readback.pages.map(p=>p.screenshot),runtimeScreens:job.candidates.map(p=>path.join(root,'后台运行验收',p.page+'.png')),foregroundChangedSteps:native.foregroundChangedSteps};
}catch(e){status.failedPhase=status.phase;status.error=e.stack;status.retryAllowed=false;
 if(fs.existsSync(path.join(root,'pipeline-result.json')))status.nativeFailure=JSON.parse(fs.readFileSync(path.join(root,'pipeline-result.json'),'utf8'));
 const runtimeReport=path.join(root,'后台运行验收','运行验收.json');if(fs.existsSync(runtimeReport)){const r=JSON.parse(fs.readFileSync(runtimeReport,'utf8'));status.runtimeFailure={failure:r.failure,pages:r.pages.length,events:r.events.length};}
}
finally {
 status.phase='清理本次独立测试进程';save();let clean=false;
 try {
  if(fs.existsSync(path.join(root,'isolated-session.json'))){
   run(job.python,[path.join(root,'desktop_task.py'),'finish'],45000);
   const end=JSON.parse(fs.readFileSync(path.join(root,'结束验证.json'),'utf8'));
   // The closing helper may hold the last desktop reference. Check again from
   // a separate process after it exits; do not equate an error with release.
   run(job.python,[path.join(root,'verify_cleanup.py')],15000);
   const check=JSON.parse(fs.readFileSync(path.join(root,'独立退出复核.json'),'utf8'));
   assert.ok(end.closed&&check.desktopReleased&&!end.remainingWindows.length);status.cleanup={...end,desktopReleased:check.desktopReleased,desktopLookupError:check.desktopLookupError,independentRecheck:true};
  }
  clean=true;
 }catch(e){status.cleanupError=e.message;}
 try{const sourceHash=createHash('sha256').update(fs.readFileSync(job.source)).digest('hex');status.sourceUnchanged=sourceHash===job.sourceSha256;if(!status.sourceUnchanged)status.error='执行期间原稿发生变化，请重新核对';}
 catch(e){status.sourceUnchanged=false;status.error='结束时无法核对原稿：'+e.message;}
 status.status=!clean?'needs-attention':checksPassed&&status.sourceUnchanged?'passed':'failed';status.phase='结束';status.finishedAt=new Date().toISOString();
 status.boundary='工程/原生重开/导出/业务事件跳转的技术验证；视觉需审阅截图。未模拟鼠标键盘，未切换桌面；前台句柄变化可能来自用户切换，不据此声称连续无干扰监测。不包含鼠标命中测试、复杂交互、RP8 或客户验收。';
 save();if(clean&&JSON.parse(fs.readFileSync(job.lock,'utf8')).jobId===job.jobId)fs.unlinkSync(job.lock);
}
