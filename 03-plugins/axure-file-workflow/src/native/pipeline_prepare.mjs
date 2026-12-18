import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {readRecords,encodeRecord,replaceRecord} from '../../vendor/zee-rp/scripts/rp-records.mjs';
import {parsePayload,encodePayload,field} from '../../vendor/zee-rp/scripts/parse-payload.mjs';
import {readRp} from '../../vendor/zee-rp/scripts/rp-read.mjs';
import {NATIVE_LIMITS} from './limits.mjs';
const base=path.dirname(fileURLToPath(import.meta.url));
const hash=b=>createHash('sha256').update(b).digest('hex');
export function prepareJob(source,expectedSha256,jobName,outputBase,projectRoot){
 if(!/^[\w\u4e00-\u9fff-]{1,80}$/.test(jobName))throw Error('Invalid job name');
 if(!projectRoot)throw Error('A registered project is required');
 source=fs.realpathSync(source);
 const rel=path.relative(fs.realpathSync(projectRoot),source);
 if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||path.extname(source).toLowerCase()!=='.rp')
   throw Error('Source outside registered project');
 const bytes=fs.readFileSync(source);assert.equal(hash(bytes),expectedSha256);assert.ok(bytes.length<32*1024*1024);
 const doc=readRp(bytes);assert.equal(doc.problems.length,0);assert.ok(doc.pages.length>0&&doc.pages.length<=NATIVE_LIMITS.pages);assert.ok(doc.counts.widgets<=NATIVE_LIMITS.widgets&&doc.counts.actions<=NATIVE_LIMITS.actions);
 const job=path.join(outputBase,jobName);assert.equal(fs.existsSync(job),false);
 const html=path.join(job,'原生HTML'),records=readRecords(bytes);
 const configs=records.filter(r=>r.className==='Axure:HtmlPrototypeGeneratorConfiguration');assert.equal(configs.length,1);
 const settings=records.filter(r=>r.className==='Axure:DocumentSettings');assert.equal(settings.length,1);
 const candidates=[];
 for(let i=0;i<doc.pages.length;i++){
  const page=doc.pages[i];assert.ok(!/[<>:"/\\|?*]/.test(page.name));
  const pageGuid=parsePayload(records[page.record]).roots.find(n=>n.tag===30).values[1];
  const c=configs[0],cg=parsePayload(c),cv=field(cg.objects.get(1).body,'destination-folder');assert.equal(cv.tag,8);
  const strings=[...c.strings,html];cv.value=strings.length;cv.text=html;
  let result=replaceRecord(bytes,c,encodeRecord(c,strings,encodePayload(cg.roots)));
  const current=readRecords(result),s=current.find(r=>r.className==='Axure:DocumentSettings'),sg=parsePayload(s),o=sg.objects.get(sg.roots.find(n=>n.tag===15).value);
  const guids=sg.roots.find(n=>n.tag===30).values;
  let ix=guids.indexOf(pageGuid)+1;if(!ix){guids.push(pageGuid);ix=guids.length;}
  const empty=guids.indexOf('00000000000000000000000000000000')+1;assert.ok(empty>0);
  const selected=field(o.body,'selected-tab-package-id'),selectedObj=field(o.body,'selected-tab-object-id');assert.equal(selected.tag,17);assert.equal(selectedObj.tag,17);selected.value=ix;selectedObj.value=empty;
  const tabs=field(o.body,'open-tab-package-ids'),objs=field(o.body,'open-tab-object-ids');assert.equal(tabs.tag,2);assert.equal(objs.tag,2);assert.equal(tabs.items.length,objs.items.length);
  if(!tabs.items.some(n=>n.value===ix)){tabs.items.push({tag:17,value:ix});objs.items.push({tag:17,value:empty});}
  result=replaceRecord(result,s,encodeRecord(s,s.strings,encodePayload(sg.roots)));
  const final=readRecords(result);assert.equal(final.length,records.length);
  for(let j=0;j<records.length;j++)if(j!==c.index&&j!==settings[0].index)assert.equal(final[j].raw.equals(records[j].raw),true);
  assert.equal(readRp(result).problems.length,0);
  candidates.push({name:`page_${String(i+1).padStart(2,'0')}.rp`,page:page.name,pageGuid,expectedHtml:page.name+'.html',sha256:hash(result),bytes:result});
 }
 fs.mkdirSync(job);fs.mkdirSync(html);
 for(const name of ['desktop_task.py','uia_probe.py','pipeline_run.py','native_policy.py','verify_cleanup.py'])fs.copyFileSync(path.join(base,name),path.join(job,name),fs.constants.COPYFILE_EXCL);
 fs.writeFileSync(path.join(job,'原稿快照.rp'),bytes,{flag:'wx'});
 for(const c of candidates)fs.writeFileSync(path.join(job,c.name),c.bytes,{flag:'wx'});
 const manifest={source,sourceSha256:hash(bytes),job,html,sourceCounts:doc.counts,candidates:candidates.map(({bytes,...c})=>c),allowedCommands:['保存(S)','在HTML文件中重新生成当前页面(R)'],sourceUnchanged:hash(fs.readFileSync(source))===hash(bytes)};
 fs.writeFileSync(path.join(job,'job.json'),JSON.stringify(manifest,null,2),{flag:'wx'});return manifest;
}

