import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {Client} from '../../node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import {StreamableHTTPClientTransport} from '../../node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js';
import {readRp} from '../../vendor/zee-rp/scripts/rp-read.mjs';
import {matchesNativeBounds} from './bounds.mjs';
const root=fs.realpathSync(process.argv[2]),job=JSON.parse(fs.readFileSync(path.join(root,'job.json'),'utf8'));
const expected=path.join(root,job.candidates.at(-1).name),out=path.join(root,'原生重开回读');fs.mkdirSync(out);
const discovery=JSON.parse(fs.readFileSync(path.join(process.env.LOCALAPPDATA,'Axure','mcp-server.json'),'utf8'));assert.match(discovery.url,/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
const client=new Client({name:'axure-background-readback',version:'1.0.0'});
const report={pages:[],version:discovery.version,roundedNativeBounds:[]};
const source=readRp(fs.readFileSync(path.join(root,'原稿快照.rp'))),saved=readRp(fs.readFileSync(expected));
assert.equal(saved.problems.length,0);assert.deepEqual(saved.counts,source.counts);
const normalize=doc=>doc.pages.map(p=>({name:p.name,widgets:p.widgets.map(w=>({name:w.name,type:w.type,text:w.text??'',x:w.x,y:w.y,w:w.w,h:w.h,interactions:w.interactions??[]}))}));
assert.deepEqual(normalize(saved),normalize(source),'原生保存不能改变页面内容或交互');
async function call(name,args){const r=await client.callTool({name,arguments:args},undefined,{timeout:30000});assert.ok(!r.isError);return r;}
const json=r=>JSON.parse(r.content.find(c=>c.type==='text').text);
try {await client.connect(new StreamableHTTPClientTransport(new URL(discovery.url)));
 const docs=json(await call('list_documents',{}));const doc=docs.find(d=>path.resolve(d.filePath).toLowerCase()===expected.toLowerCase());assert.ok(doc);report.document=doc;
 const documentId=doc.documentId,sitemap=json(await call('get_sitemap',{documentId}));assert.equal(sitemap.pages.length,job.candidates.length);
 for(const p of sitemap.pages){const tree=json(await call('get_page',{documentId,pageId:p.id,includeStyle:true}));assert.ok(!tree.truncated);
  const expectedPage=source.pages.find(e=>e.name===p.name);assert.ok(expectedPage);assert.equal(tree.widgets.length,expectedPage.widgets.length);
  for(const w of expectedPage.widgets){const actual=tree.widgets.filter(a=>a.name===w.name);assert.equal(actual.length,1);assert.equal((actual[0].text??'').replaceAll('\r\n','\n'),(w.text??'').replaceAll('\r\n','\n'));
   const exact={x:w.x,y:w.y,width:w.w,height:w.h},native=actual[0].bounds;
   if(JSON.stringify(native)!==JSON.stringify(exact)){
    // Native MCP exposes enclosing integer dimensions for these fractional lines.
    // File-to-file geometry above is still required to be exactly unchanged.
    assert.ok(matchesNativeBounds(exact,native),'Official integer bounds differ beyond rounding: '+JSON.stringify({exact,native}));
    report.roundedNativeBounds.push({page:p.name,widget:w.name,source:exact,native});
   }
  }
  const screen=await call('get_screenshot',{documentId,packageId:p.id,maxDimension:2048});const img=screen.content.find(c=>c.type==='image');assert.ok(img);const filename=path.join(out,p.name+'.png');fs.writeFileSync(filename,Buffer.from(img.data,'base64'),{flag:'wx'});
  report.pages.push({page:p,tree,screenshot:filename});
 }
 assert.equal(report.pages.reduce((n,p)=>n+p.tree.widgets.length,0),job.sourceCounts.widgets);report.status='passed';
 fs.writeFileSync(path.join(out,'官方回读.json'),JSON.stringify(report,null,2),{flag:'wx'});console.log(JSON.stringify({status:report.status,document:doc,pages:report.pages.map(p=>({name:p.page.name,widgets:p.tree.widgets.length}))}));
}catch(e){report.status='failed';report.failure=e.stack;throw e;}
finally{
 if(!fs.existsSync(path.join(out,'官方回读.json')))fs.writeFileSync(path.join(out,'官方回读.json'),JSON.stringify(report,null,2),{flag:'wx'});
 await client.close();
}
