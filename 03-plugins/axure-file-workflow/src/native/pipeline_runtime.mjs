import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir,realpath} from 'node:fs/promises';
import {resolve,join,extname,sep} from 'node:path';
import assert from 'node:assert/strict';
import {invokeAndWait} from './runtime_navigation.mjs';
const require=createRequire(import.meta.url);
const root=await realpath(process.argv[2]),job=JSON.parse(await readFile(join(root,'job.json'),'utf8'));
const {chromium}=require(job.dependencies.playwright);
assert.equal(root,job.job);const html=await realpath(job.html),out=join(root,'后台运行验收');await mkdir(out);
const requests=[],errors=[],blocked=[],pages=[],events=[];
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.gif':'image/gif'};
const server=createServer(async(req,res)=>{
 try {const name=resolve(html,'.'+decodeURIComponent(new URL(req.url,'http://localhost').pathname));
  if(!name.startsWith(html+sep))throw Error('path');const file=await realpath(name);if(!file.startsWith(html+sep))throw Error('link');
  const bytes=await readFile(file);requests.push({path:file.slice(html.length+1),status:200});res.writeHead(200,{'Content-Type':mime[extname(file)]||'application/octet-stream'});res.end(bytes);
 }catch {requests.push({path:req.url,status:404});res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
let browser;const report={status:'running',mode:'headless-original-runtime-events',operatingSystemInput:false,pages,events,errors,blocked,requests};
try {
 browser=await chromium.launch({headless:true,executablePath:job.dependencies.browser});
 const context=await browser.newContext({viewport:{width:390,height:844},deviceScaleFactor:1});
 await context.route('**/*',route=>{if(new URL(route.request().url()).origin===origin)return route.continue();blocked.push(route.request().url());return route.abort();});
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 for(const candidate of job.candidates){
  const url=origin+'/'+encodeURIComponent(candidate.expectedHtml);await page.goto(url,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>typeof window.$axure?.internal==='function');assert.equal(await page.title(),candidate.page);
  const snapshot=await page.evaluate(()=>{
   const widgets=[];$axure.internal($ax=>{for(const el of document.querySelectorAll('[data-label]')){const obj=$ax.getObjectFromElementId(el.id);if(!obj)continue;
    widgets.push({id:el.id,label:el.dataset.label,text:el.innerText,visible:el.getBoundingClientRect().width>0,interactionMap:obj.interactionMap??{}});}});
   return {title:document.title,widgets,brokenImages:[...document.images].filter(i=>!i.complete||i.naturalWidth===0).map(i=>i.src),width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight};
  });
  assert.deepEqual(snapshot.brokenImages,[]);assert.ok(snapshot.widgets.length>0);pages.push(snapshot);
  await page.screenshot({path:join(out,candidate.page+'.png'),fullPage:true});
  for(const w of snapshot.widgets){
   const keys=Object.keys(w.interactionMap);if(!keys.length)continue;assert.deepEqual(keys,['onClick'],'Only simple OnClick navigation is validated');
   const ix=w.interactionMap.onClick;assert.equal(ix.cases.length,1);const c=ix.cases[0];assert.ok(!c.disabled&&!c.conditionString);assert.equal(c.actions.length,1);
   const a=c.actions[0];assert.equal(a.action,'linkWindow');assert.equal(a.linkType,'current');assert.ok(!a.disabled);assert.equal(a.target.targetType,'page');
   const target=job.candidates.find(p=>p.expectedHtml===a.target.url);assert.ok(target,'Target must be a known local page');
   await page.goto(url,{waitUntil:'networkidle'});
   const invoked=await invokeAndWait(page,{id:w.id,label:w.label},target);
   assert.equal(await page.title(),target.page);
   events.push({...invoked,from:candidate.page,to:target.page,url:decodeURIComponent(new URL(page.url()).pathname),passed:true});
  }
 }
 assert.equal(events.length,job.sourceCounts.actions);assert.equal(pages.reduce((n,p)=>n+p.widgets.length,0),job.sourceCounts.widgets);
 assert.equal(errors.length,0);assert.deepEqual(requests.filter(r=>r.status===404&&!r.path.includes('favicon')),[]);
 report.status='passed';report.boundary='原型原有业务事件及实际跳转通过；未模拟鼠标键盘，不包含鼠标命中区域验收。外部请求阻断。';
} catch(e){report.status='failed';report.failure=e.stack;process.exitCode=1;}
finally {if(browser)await browser.close();await new Promise(r=>server.close(r));report.browserClosed=true;report.serverClosed=true;
 await writeFile(join(out,'运行验收.json'),JSON.stringify(report,null,2),{flag:'wx'});console.log(JSON.stringify({status:report.status,pages:pages.map(p=>({title:p.title,widgets:p.widgets.length,brokenImages:p.brokenImages})),events,errors,missing:requests.filter(r=>r.status===404),failure:report.failure},null,2));}
