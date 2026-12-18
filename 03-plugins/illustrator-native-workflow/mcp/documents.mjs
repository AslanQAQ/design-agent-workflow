import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';

export function aiPath(value) {
  if(typeof value!=='string'||!path.isAbsolute(value)||value.startsWith('\\\\')||path.extname(value).toLowerCase()!=='.ai')throw Error('需要明确的本地 .ai 完整路径');
  return path.resolve(value);
}
const literal=value=>JSON.stringify(value);
export const lookup=`function mcpDocument(p){var wanted=File(p).fsName.toLowerCase(),d=null;for(var i=0;i<app.documents.length;i++){var x=app.documents[i];try{if(x.fullName.fsName.toLowerCase()===wanted){if(d)throw Error('Duplicate document path');d=x;}}catch(e){if(String(e).indexOf('Duplicate')>=0)throw e;}}if(!d)throw Error('Target document is not open');return d;}\n`;
export function documentGuard(value){return lookup+'var doc=mcpDocument('+literal(aiPath(value))+');if(app.activeDocument!==doc)throw Error("Target is not the active document; no edit started");\n';}
export function documentScript(action,input,output) {
  input=aiPath(input);
  if(action==='open')return `var p=${literal(input)},d=null,reused=false;try{${lookup}d=mcpDocument(p);reused=true;}catch(e){if(String(e).indexOf('not open')<0)throw e;}if(!d)d=app.open(File(p));mcpStringify({path:d.fullName.fsName,name:d.name,saved:d.saved,reused:reused});`;
  const head=lookup+'var doc=mcpDocument('+literal(input)+');';
  if(action==='inspect')return head+'var texts=[];for(var i=0;i<doc.textFrames.length;i++){var t=doc.textFrames[i];texts.push({name:t.name,text:t.contents});}mcpStringify({path:doc.fullName.fsName,saved:doc.saved,layers:doc.layers.length,artboards:doc.artboards.length,texts:texts,paths:doc.pathItems.length,placed:doc.placedItems.length,raster:doc.rasterItems.length});';
  if(action==='save_as')return head+'if(app.activeDocument!==doc)throw Error("Target is not active; no save started");var f=File('+literal(aiPath(output))+');if(f.exists)throw Error("Output exists");doc.saveAs(f,new IllustratorSaveOptions());mcpStringify({path:doc.fullName.fsName,saved:doc.saved});';
  if(action==='close')return head+'if(!doc.saved)throw Error("Unsaved document: refusing to close");doc.close(SaveOptions.DONOTSAVECHANGES);mcpStringify({closed:true});';
  throw Error('Unknown document action');
}
export async function validationCopy(input,output,expected) {
  input=aiPath(input);output=aiPath(output);
  if(!/^[0-9a-f]{64}$/i.test(expected??''))throw Error('独立副本必须提供原稿 SHA256');
  const bytes=await fs.readFile(input),digest=createHash('sha256').update(bytes).digest('hex');
  if(digest!==expected.toLowerCase())throw Error('原稿已变化，未复制');
  await fs.writeFile(output,bytes,{flag:'wx'});
  const copied=createHash('sha256').update(await fs.readFile(output)).digest('hex');
  const after=createHash('sha256').update(await fs.readFile(input)).digest('hex');
  if(copied!==digest||after!==digest)throw Error('复制期间文件变化；保留副本供检查，不能当验收通过');
  return {ok:true,path:output,sha256:copied,sourceUnchanged:true,nativeAcceptance:false};
}
