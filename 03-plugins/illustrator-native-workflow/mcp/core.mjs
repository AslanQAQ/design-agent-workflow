import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createConnection, readSettings } from './connection.mjs';
import {aiPath,documentScript,documentGuard,validationCopy} from './documents.mjs';
import {diagnose} from './local_checks.mjs';
import {RasterExports,rasterArguments,rasterScript} from './raster.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const workflow = await fs.readFile(path.join(root, 'WORKFLOW.txt'), 'utf8');
const recoveryHint = 'Execution may be incomplete or still waiting on an Illustrator dialog. Inspect the current document and dialog before retrying; then run health_check. Do not continue dependent saves, closes, exports, or acceptance records.';
const safeTextLookup = `function mcpFindTextFrame(doc,name){
  var found=null;
  for(var i=0;i<doc.textFrames.length;i++){
    var item=doc.textFrames[i];
    if(item.name===name){if(found!==null)throw Error('Ambiguous text frame name: '+name);found=item;}
  }
  if(found===null)throw Error('Text frame not found: '+name);
  return found;
}\n`;
export function createDispatcher(configPath) {
const connection = createConnection(configPath);
let workflowRead=false;
let healthOk=false;
const ownedPaths=new Set();
const exports=new RasterExports();
let requestSent=false;
const objectSchema = (properties = {}, required = []) => ({
  type: 'object', properties, required, additionalProperties: false
});
const timeoutSchema = {type:'number',minimum:1,maximum:120};
const codeSchema = {type:'string',minLength:1,maxLength:1000000};
const svgPathSchema = {type:'string',maxLength:500};
const tools = [
  {name:'diagnose',description:'只读列出 Illustrator 可访问弹窗并分类；不依赖桥接、不点击或切换窗口。无弹窗不等于空闲。',inputSchema:objectSchema(),annotations:{readOnlyHint:true,openWorldHint:false}},
  {name:'export_raster',description:'按画板原生捕获 PNG，JPG由同版捕获转码；英文临时路径避免文件名提示，不切画板、不改变源稿保存状态，解码后无覆盖复制到指定中文路径。异常只查询原 exportId。',inputSchema:objectSchema({documentPath:{type:'string'},outputPath:{type:'string'},artboardIndex:{type:'integer',minimum:0},resolutionPpi:{type:'number',minimum:72,maximum:600},quality:{type:'integer',minimum:0,maximum:100},transparent:{type:'boolean'}},['documentPath','outputPath']),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
  {name:'export_raster_status',description:'核对原导出完成回执并完成本地复制；不重发原生导出，不覆盖已有目标。',inputSchema:objectSchema({exportId:{type:'string'}},['exportId']),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
  {name:'document',description:'固定文档流程：open 单独打开，inspect 单独读结构，save_as 另存新 AI，close 仅关闭本连接打开且已保存的文档；copy_for_validation 按哈希复制独立测试稿。不得覆盖旧稿。',inputSchema:objectSchema({action:{type:'string',enum:['open','inspect','save_as','close','copy_for_validation']},documentPath:{type:'string'},outputPath:{type:'string'},expectedSha256:{type:'string'}},['action','documentPath']),annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}},
  {name:'start_connection',description:'开始 Illustrator 做图任务时传 openIllustrator=true，按需打开本机 Illustrator 主程序，已打开则复用。仅准备服务、检查连接或用户限制前台时省略。随后以 health_check 实测。',inputSchema:objectSchema({openIllustrator:{type:'boolean',description:'仅在本次允许打开 Illustrator 做图时设为 true。默认只准备连接服务。'}}),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
  {name:'stop_connection',description:'用户要求结束连接时，停止此插件管理的空闲连接服务，不关闭 Illustrator 或作品。绘图中拒绝停止；原手动服务不被强杀。',inputSchema:objectSchema(),annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}},
  {name:'get_workflow',description:'Illustrator 原生 AI 制作与交付固定流程。每个新任务先读取，再健康检查，按流程验证可编辑源稿、重新打开、修改副本及导出。',inputSchema:objectSchema(),annotations:{readOnlyHint:true,openWorldHint:false}},
  {name:'health_check',description:'只读验证本对话入口、本机共享桥接、CEP 面板以及真实 Illustrator 脚本。报告断在哪一层。首次使用先读取 get_workflow。',inputSchema:objectSchema(),annotations:{readOnlyHint:true,openWorldHint:false}},
  {name:'run_script',description:'在本机 Illustrator 执行 ES3 ExtendScript。先读 get_workflow 并 health_check。按名称查文字用 mcpFindTextFrame(doc,name)，禁止 textFrames.getByName；打开、检查、保存、关闭分步执行。只修改授权文档。',inputSchema:objectSchema({code:codeSchema,timeoutSeconds:timeoutSchema},['code']),annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}},
  {name:'validate_document',description:'只读检查 Illustrator 原生图层、文本、矢量、画板和尺寸；按本次需求验证。',inputSchema:objectSchema({rules:{type:'object'},timeoutSeconds:timeoutSchema}),annotations:{readOnlyHint:true,openWorldHint:false}},
  {name:'run_and_validate',description:'生成 Illustrator 原生对象后验证 DOM，并可导出 SVG 检查。先读取 get_workflow；这不代替保存和重新打开 AI 的验证。',inputSchema:objectSchema({code:codeSchema,rules:{type:'object'},exportSvg:{type:'boolean'},path:svgPathSchema,timeoutSeconds:timeoutSchema},['code']),annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}},
  {name:'export_preview',description:'将当前任务文档导出 SVG 预览供检查；预览不代替原生 AI 源稿。避免覆盖已有文件。',inputSchema:objectSchema({path:svgPathSchema}),annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}}
];
for(const t of tools)if(['run_script','run_and_validate','validate_document','export_preview'].includes(t.name))t.inputSchema.properties.documentPath={type:'string',description:'已打开目标 AI 的完整路径；提供后在执行前核对身份，目标不是活动文档则停止，不切换用户文档。'};
const allowed = new Set(tools.map(t=>t.name));

function validateArguments(name, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('arguments must be an object');
  const schema = tools.find(t=>t.name===name).inputSchema;
  if (Object.keys(args).some(k=>!Object.hasOwn(schema.properties,k))) throw new Error('Unexpected argument');
  if (Object.hasOwn(args,'openIllustrator') && typeof args.openIllustrator !== 'boolean') throw new Error('openIllustrator must be a boolean');
  for (const k of schema.required) if (!Object.hasOwn(args,k)) throw new Error('Missing required argument: '+k);
  if(args.documentPath!==undefined)aiPath(args.documentPath);
  if(name==='export_raster')rasterArguments(args);
  if(name==='export_raster_status'&&(typeof args.exportId!=='string'||!args.exportId))throw Error('exportId required');
  if(name==='document'){
    if(!schema.properties.action.enum.includes(args.action))throw Error('Unknown document action');
    if(['save_as','copy_for_validation'].includes(args.action)){aiPath(args.outputPath);if(args.documentPath.toLowerCase()===args.outputPath.toLowerCase())throw Error('Output must be a new version');}
    else if(args.outputPath!==undefined||args.expectedSha256!==undefined)throw Error('Unexpected document action arguments');
  }
  if (Object.hasOwn(args,'code') && (typeof args.code!=='string'||!args.code.trim()||args.code.length>1000000)) throw new Error('code must contain 1-1000000 characters');
  if (Object.hasOwn(args,'timeoutSeconds') && (typeof args.timeoutSeconds!=='number'||!Number.isFinite(args.timeoutSeconds)||args.timeoutSeconds<1||args.timeoutSeconds>120)) throw new Error('timeoutSeconds must be between 1 and 120');
  if (Object.hasOwn(args,'rules') && (!args.rules||typeof args.rules!=='object'||Array.isArray(args.rules))) throw new Error('rules must be an object');
  if (Object.hasOwn(args,'path') && (typeof args.path!=='string'||args.path.length>500||(args.path&&!args.path.toLowerCase().endsWith('.svg')))) throw new Error('path must be empty or end with .svg');
  if (Object.hasOwn(args,'exportSvg') && typeof args.exportSvg!=='boolean') throw new Error('exportSvg must be boolean');
}
async function settings() {
  return readSettings(configPath);
}
async function bridgeCall(name,args) {
  const config = await settings();
  let response;
  try {
    requestSent=true;
    response=await fetch('http://127.0.0.1:'+config.port+'/command',{
      method:'POST',redirect:'error',
      headers:{'Content-Type':'application/json','X-Illustrator-MCP-Token':config.token},
      body:JSON.stringify({tool:name,arguments:args}),
      signal:AbortSignal.timeout(130000)
    });
  } catch (e) {
    if (e.name==='TimeoutError'||e.name==='AbortError') throw new Error('Bridge request timed out; inspect Illustrator before retrying to avoid duplicate edits');
    throw new Error('本机 Illustrator 连接服务没有响应。新开始且允许打开软件的做图任务用 start_connection({openIllustrator:true})，随后 health_check。若前一操作结果未知，先保留现场并核对。');
  }
  if (!response.ok) throw new Error('Bridge HTTP '+response.status+(response.status===401?' (local authentication failed)':response.status===404?' (this service has no /command endpoint)':'')+'. '+recoveryHint);
  let result;
  try {result=await response.json();} catch {throw new Error('Invalid bridge response. '+recoveryHint);}
  if (!result || typeof result!=='object' || Array.isArray(result) || typeof result.ok!=='boolean')
    throw new Error('Unconfirmed bridge result. '+recoveryHint);
  return result;
}
const textResult = value => ({content:[{type:'text',text:typeof value==='string'?value:JSON.stringify(value,null,2)}],...(value?.ok===false?{isError:true}:{})});
async function callTool(name,args) {
  requestSent=false;
  if (!allowed.has(name)) throw new Error('Unknown tool');
  if (['run_script','run_and_validate'].includes(name) && !process.argv.slice(2).includes('--allow-scripts'))
    throw Error('Script execution disabled. Review the code before opting in with --allow-scripts.');
  validateArguments(name,args);
  if(name==='get_workflow') {workflowRead=true; return textResult(workflow);}
  if(name==='diagnose'||name==='export_raster_status'){
    if(!workflowRead)throw Error('Read get_workflow first');
    return textResult(name==='diagnose'?await diagnose():await exports.status(args.exportId));
  }
  if(name==='document'&&args.action==='copy_for_validation'){
    if(!workflowRead)throw Error('Read get_workflow first');
    requestSent=true;
    return textResult(await validationCopy(args.documentPath,args.outputPath,args.expectedSha256));
  }
  if(name==='start_connection') {
    if(!workflowRead) throw new Error('Read get_workflow before starting a connection');
    healthOk=false;
    return textResult(await connection.start(args));
  }
  if(name==='stop_connection') {healthOk=false; return textResult(await connection.stop());}
  if(name==='health_check') {
    healthOk=false;
    if(!workflowRead) throw new Error('Read get_workflow before health_check');
    let bridge;
    try { bridge=await bridgeCall('health_check',{}); }
    catch (error) { return textResult({ok:false,layer:'bridge_service',error:error.message}); }
    if(!bridge.ok||!bridge.cepConnected) {
      let local;
      try { local=await diagnose(); } catch { /* The process state remains unknown. */ }
      const seen=local?.ok && Array.isArray(local.applicationInstances) ? local.applicationInstances.length>0 : null;
      return textResult({ok:false,layer:seen===false?'illustrator_not_observed':'illustrator_panel',
        applicationWindowObserved:seen,bridge});
    }
    const script=await bridgeCall('run_script',{code:'mcpStringify({version:app.version,documents:app.documents.length,name:app.documents.length?app.activeDocument.name:null})',timeoutSeconds:15});
    healthOk=script.ok===true;
    return textResult({ok:script.ok===true,layer:script.ok?'ready':'illustrator_script',workflowVersion:'1.4.1',bridge,script});
  }
  if(name!=='validate_document') {
    if(!workflowRead) throw new Error('Read get_workflow before modifying Illustrator or exporting files');
    if(!healthOk) throw new Error('Call health_check successfully before modifying Illustrator or exporting files');
  }
  if(name==='export_raster'){
    const job=await exports.prepare(args);
    let response;
    try {
      response=await bridgeCall('run_script',{code:rasterScript(job),timeoutSeconds:120});
    } catch(error) {
      healthOk=false;
      response={transportError:error.message};
    }
    try {
      if(response.ok===false) await exports.record(job,'native-error',String(response.error || 'Native script returned failure'));
      if(response.transportError) await exports.record(job,'transport-error',response.transportError);
      const status=await exports.status(job.id);
      if(!status.ok || response.ok!==true) healthOk=false;
      return textResult({...status,bridgeConfirmed:response.ok===true});
    } catch(error) {
      healthOk=false;
      return textResult({ok:false,status:'verification_failed',exportId:job.id,error:error.message,
        retryAllowed:false,nextStep:'Query this exportId after inspecting the existing files.'});
    }
  }
  if((name==='export_preview'||name==='run_and_validate'&&args.exportSvg)&&args.path){
    if(!path.isAbsolute(args.path))throw Error('Preview requires an absolute output path');
    try{await fs.access(args.path);throw Error('Preview output exists; choose a new version');}catch(e){if(e.code!=='ENOENT')throw e;}
    await fs.access(path.dirname(args.path));
  }
  if(name==='document'){
    const input=aiPath(args.documentPath),key=input.toLowerCase();
    if(args.action==='close'&&!ownedPaths.has(key))throw Error('Refusing to close a document not opened by this connection');
    if(args.action==='open')await fs.access(input);
    if(args.action==='save_as'){
      try{await fs.access(args.outputPath);throw Error('Output exists; choose a new version');}catch(e){if(e.code!=='ENOENT')throw e;}
      await fs.access(path.dirname(args.outputPath));
    }
    const result=await bridgeCall('run_script',{code:documentScript(args.action,input,args.outputPath),timeoutSeconds:30});
    if(result.ok!==true){healthOk=false;return textResult({...result,recoveryRequired:true,retryAllowed:false});}
    // The bridge returns script content as a string. Ownership is granted only
    // after a positively parsed reply, never after a transport success alone.
    let data=result.value;
    if(typeof data==='string'){try{data=JSON.parse(data);}catch{data=null;}}
    if(!data||typeof data!=='object')throw Error('Unconfirmed document reply; inspect before continuing');
    if(args.action==='open'&&(typeof data.reused!=='boolean'||aiPath(data.path).toLowerCase()!==key))throw Error('Open document identity not confirmed');
    if(args.action==='close'&&data.closed!==true)throw Error('Close not confirmed');
    if(args.action==='save_as'&&(data.saved!==true||aiPath(data.path).toLowerCase()!==aiPath(args.outputPath).toLowerCase()))throw Error('Save identity/state not confirmed');
    if(args.action==='open'&&data?.reused===false)ownedPaths.add(key);
    if(args.action==='close')ownedPaths.delete(key);
    if(args.action==='save_as'){
      const stat=await fs.stat(args.outputPath);if(!stat.size)throw Error('Saved file is empty');
      if(ownedPaths.delete(key))ownedPaths.add(aiPath(args.outputPath).toLowerCase());
    }
    return textResult({...result,document:data,stage:args.action,nativeAcceptance:false});
  }
  if(name==='run_script'||name==='run_and_validate') {
    // Prevent the observed unsafe direct lookup pattern. This is a workflow guard,
    // not a JavaScript sandbox; indirect code and evalFile still require review.
    if(/\btextFrames\s*(?:\.\s*getByName|\[\s*['"]getByName['"]\s*\])\s*\(/.test(args.code))
      throw new Error('Unsafe Illustrator text lookup blocked before execution. Use mcpFindTextFrame(doc,name), which enumerates text frames and checks for missing or duplicate names.');
    args={...args,code:safeTextLookup+(args.documentPath?documentGuard(args.documentPath):'')+args.code};
  }
  if(args.documentPath&&!['run_script','run_and_validate'].includes(name)){
    const gate=await bridgeCall('run_script',{code:documentGuard(args.documentPath)+'mcpStringify({targetMatched:true});',timeoutSeconds:15});
    if(gate.ok!==true){healthOk=false;return textResult({...gate,retryAllowed:false});}
  }
  const {documentPath,...bridgeArgs}=args;
  if(name==='run_and_validate'){
    const run=await bridgeCall('run_script',{code:bridgeArgs.code,timeoutSeconds:bridgeArgs.timeoutSeconds});
    if(!run.ok){healthOk=false;return textResult({ok:false,stage:'script',run,retryAllowed:false,validationSkipped:true,exportSkipped:true});}
    const validation=await bridgeCall('validate_document',{rules:bridgeArgs.rules??{},timeoutSeconds:bridgeArgs.timeoutSeconds});
    if(!validation.ok){healthOk=false;return textResult({ok:false,stage:'validation',run,validation,retryAllowed:false,exportSkipped:true});}
    const exported=bridgeArgs.exportSvg?await bridgeCall('export_preview',{path:bridgeArgs.path??''}):{ok:true,skipped:true};
    if(!exported.ok)healthOk=false;
    return textResult({ok:exported.ok,run,validation,export:exported});
  }
  const result=await bridgeCall(name,bridgeArgs);
  if(result.ok!==true) {
    healthOk=false;
    return textResult({...result,recoveryRequired:true,retryAllowed:false,nextStep:recoveryHint});
  }
  return textResult(result);
}
return async function dispatch(request) {
  if (!request || typeof request!=='object'||Array.isArray(request)||request.jsonrpc!=='2.0'||typeof request.method!=='string') {
    return {jsonrpc:'2.0',id:request?.id??null,error:{code:-32600,message:'Invalid Request'}};
  }
  if(!Object.hasOwn(request,'id')) return null;
  const reply = result => ({jsonrpc:'2.0',id:request.id,result});
  if(request.method==='initialize') {
    workflowRead=false; healthOk=false;
    const offered=request.params?.protocolVersion;
    const versions=['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
    return reply({protocolVersion:versions.includes(offered)?offered:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'illustrator_native_workflow',version:'1.4.1'},instructions:workflow});
  }
  if(request.method==='ping') return reply({});
  if(request.method==='tools/list') return reply({tools});
  if(request.method==='tools/call') {
    try {return reply(await callTool(request.params?.name,request.params?.arguments??{}));}
    catch(e) {
      // A past successful health check cannot authorize work after any tool failure.
      healthOk=false;
      return reply({content:[{type:'text',text:JSON.stringify({error:e.message,outcome:requestSent?'unknown':'not-started',retryAllowed:false,recoveryRequired:requestSent})}],isError:true});
    }
  }
  return {jsonrpc:'2.0',id:request.id,error:{code:-32601,message:'Method not found'}};
}
}
