import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {aiPath,documentGuard} from './documents.mjs';
import {inspectRaster,convertJpeg} from './local_checks.mjs';

export function rasterArguments(a){
  aiPath(a.documentPath);
  if(typeof a.outputPath!=='string'||!path.isAbsolute(a.outputPath)||a.outputPath.startsWith('\\\\')||!['.png','.jpg','.jpeg'].includes(path.extname(a.outputPath).toLowerCase()))throw Error('Raster output requires a full local PNG/JPG path');
  const artboardIndex=a.artboardIndex??0,resolutionPpi=a.resolutionPpi??144,quality=a.quality??90;
  if(!Number.isInteger(artboardIndex)||artboardIndex<0||artboardIndex>999)throw Error('Invalid artboard index');
  if(!Number.isFinite(resolutionPpi)||resolutionPpi<72||resolutionPpi>600)throw Error('Resolution must be 72-600 ppi');
  if(!Number.isInteger(quality)||quality<0||quality>100)throw Error('Quality must be 0-100');
  if(a.transparent!==undefined&&typeof a.transparent!=='boolean')throw Error('transparent must be boolean');
  return {...a,outputPath:path.resolve(a.outputPath),artboardIndex,resolutionPpi,quality,transparent:a.transparent??true};
}

export function rasterScript(job){
  const a=job.args,png=job.format==='PNG';
  return `(function(){try{${documentGuard(a.documentPath)}
    if(${a.artboardIndex}>=doc.artboards.length)throw Error('Artboard does not exist');
    var r=doc.artboards[${a.artboardIndex}].artboardRect,s=${a.resolutionPpi}/72;
    if(Math.ceil(Math.abs(r[2]-r[0])*s)*Math.ceil(Math.abs(r[1]-r[3])*s)>25000000)throw Error('Export exceeds 25 million pixels');
    var wasSaved=doc.saved;
    var opt=new ImageCaptureOptions();opt.antiAliasing=true;opt.resolution=${a.resolutionPpi};
    opt.transparency=${png?a.transparent:false};
    doc.imageCapture(File(${JSON.stringify(job.source)}),r,opt);
    if(doc.saved!==wasSaved)throw Error('Source save state changed during capture; inspect before continuing');
    var receipt=File(${JSON.stringify(job.receipt)});receipt.encoding='UTF-8';
    if(!receipt.open('w'))throw Error('Cannot write export completion receipt');
    receipt.write(${JSON.stringify(job.id)});receipt.close();
    return mcpStringify({exportId:${JSON.stringify(job.id)},exportFinished:true});
  }catch(cause){
    try{
      var failure=File(${JSON.stringify(path.join(path.dirname(job.receipt),'failed.txt'))});failure.encoding='UTF-8';
      if(failure.open('w')){failure.write(${JSON.stringify(job.id)}+"\\n"+String(cause).slice(0,2000));failure.close();}
    }catch(receiptError){}
    throw cause;
  }})();`;
}

const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function readText(file) {
  try { return await fs.readFile(file,'utf8'); }
  catch(error) { if(error.code==='ENOENT') return null; throw error; }
}

async function writeRecord(file, value) {
  const tmp=file+'.'+randomUUID()+'.tmp';
  await fs.writeFile(tmp,JSON.stringify(value),'utf8');
  try { await fs.rename(tmp,file); }
  catch(error) { await fs.rm(tmp,{force:true}); throw error; }
}

async function digest(file) {
  return createHash('sha256').update(await fs.readFile(file)).digest('hex');
}

export class RasterExports {
  constructor(check=inspectRaster, temp=os.tmpdir()) {
    this.check=check;
    this.temp=temp;
    this.state=path.join(temp,'codex-ai-export-state-v1');
  }

  job(id,args) {
    const dir=path.join(this.temp,'codex-ai-capture-'+id);
    const recordDir=path.join(this.state,id);
    const key=createHash('sha256').update(path.resolve(args.outputPath).toLowerCase()).digest('hex');
    const format=path.extname(args.outputPath).toLowerCase()==='.png'?'PNG':'JPEG';
    const source=path.join(dir,'preview.png');
    return {id,args,format,dir,recordDir,source,base:path.join(dir,'preview'),
      file:format==='PNG'?source:path.join(dir,'preview.jpg'),receipt:path.join(dir,'done.txt'),
      claim:path.join(this.state,'destination-'+key)};
  }

  async prepare(input) {
    const args=rasterArguments(input), job=this.job(randomUUID(),args);
    if(!/^[\x20-\x7e]+$/.test(this.temp)) throw Error('An ASCII temporary path is required; no export started');
    try { await fs.access(args.outputPath); throw Error('Output exists; choose a new version'); }
    catch(error) { if(error.code!=='ENOENT') throw error; }
    if(!(await fs.stat(path.dirname(args.outputPath))).isDirectory()) throw Error('Output directory does not exist');
    await fs.mkdir(this.state,{recursive:true});
    try { await fs.mkdir(job.claim); }
    catch(error) {
      if(error.code!=='EEXIST') throw error;
      const owners=await fs.readdir(job.claim).catch(()=>[]);
      throw Error('This output already has an export operation; '+(owners.length?'use export_raster_status with '+owners[0]:'reservation in progress'));
    }
    try {
      await fs.mkdir(job.recordDir);
      await writeRecord(path.join(job.recordDir,'request.json'),args);
      await fs.mkdir(job.dir);
      await fs.writeFile(path.join(job.claim,job.id),'',{flag:'wx'});
    } catch(error) { await fs.rmdir(job.claim).catch(()=>{}); throw error; }
    return job;
  }

  async release(job) {
    try { await fs.unlink(path.join(job.claim,job.id)); }
    catch(error) { if(error.code==='ENOENT') return; throw error; }
    await fs.rmdir(job.claim);
  }

  async record(job,name,message) {
    await writeRecord(path.join(job.recordDir,name+'.json'),String(message).slice(0,2000));
  }

  async status(id) {
    if(typeof id!=='string'||!uuidPattern.test(id)) throw Error('Invalid exportId');
    const dir=path.join(this.state,id);
    const request=await readText(path.join(dir,'request.json'));
    if(request===null) throw Error('Export record unavailable; check the original connection or whether temporary records were cleared');
    const job=this.job(id,rasterArguments(JSON.parse(request)));
    const completed=await readText(path.join(dir,'completed.json'));
    if(completed!==null) {
      const result=JSON.parse(completed);
      try { if(await digest(job.args.outputPath)===result.sha256) return result; }
      catch(error) { if(error.code!=='ENOENT') throw error; }
      return {ok:false,status:'output_changed_or_missing',exportId:id,originalSha256:result.sha256,
        outputPath:job.args.outputPath,retryAllowed:false};
    }
    const receipt=(await readText(job.receipt))?.replace(/^\uFEFF/,'').trim();
    const common={ok:false,exportId:id,temporaryDirectory:job.dir,retryAllowed:false};
    if(receipt!==id) {
      const failure=(await readText(path.join(job.dir,'failed.txt')))?.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
      const native=await readText(path.join(dir,'native-error.json'));
      const localError=failure?.startsWith(id+'\n')?failure.slice(id.length+1).trim():'';
      if(localError||native!==null) {
        await this.release(job);
        return {...common,status:'native_failed',error:localError||JSON.parse(native)};
      }
      const transport=await readText(path.join(dir,'transport-error.json'));
      return {...common,status:'unconfirmed',reason:transport===null?'awaiting_receipt':'transport_error',
        ...(transport===null?{}:{error:JSON.parse(transport)}),nextStep:'Query this exportId again; do not repeat the native export.'};
    }
    try { return await this.publish(job); }
    catch(error) {
      const result=await readText(path.join(dir,'completed.json'));
      if(result!==null) return JSON.parse(result);
      return {...common,status:'publication_failed',error:error.message,nextStep:'Inspect the target and query this exportId; do not repeat the native export.'};
    }
  }

  async publish(job) {
    // Use a shared, immutable staging file. Its file identity proves an existing
    // destination belongs to this job even after a client exits mid-publication.
    const output=job.args.outputPath;
    const stage=path.join(path.dirname(output),'.codex-ai-'+job.id+'.part');
    let checked;
    const prepareFile=path.join(job.recordDir,'prepared.json');
    const saved=await readText(prepareFile);
    if(saved!==null) checked=JSON.parse(saved);
    else {
      const own=path.join(job.dir,'publish-'+randomUUID()+(job.format==='PNG'?'.png':'.jpg'));
      const file=job.format==='PNG'?job.source:own;
      try {
        if(job.format==='JPEG') await convertJpeg(job.source,file,job.args.quality,job.args.resolutionPpi);
        const decoded=await this.check(file);
        if(decoded.format!==job.format||!decoded.width||!decoded.height) throw Error('Decoded export does not match its requested format');
        checked={...decoded,sha256:await digest(file)};
        // A new sibling is copied and closed before it is linked into place.
        const candidate=stage+'.'+randomUUID();
        await fs.copyFile(file,candidate,constants.COPYFILE_EXCL);
        try {
          try { await fs.link(candidate,stage); }
          catch(error) { if(error.code!=='EEXIST' && !['ENOTSUP','EOPNOTSUPP','EPERM','EINVAL','ENOSYS'].includes(error.code)) throw error;
            if(error.code!=='EEXIST') await fs.copyFile(candidate,stage,constants.COPYFILE_EXCL).catch(e=>{if(e.code!=='EEXIST')throw e;});
          }
        } finally { await fs.rm(candidate,{force:true}); }
        if(await digest(stage)!==checked.sha256) throw Error('Staging file differs from the verified export');
        await writeRecord(prepareFile,checked);
      } finally { if(job.format==='JPEG') await fs.rm(own,{force:true}); }
    }
    try { await fs.link(stage,output); }
    catch(error) {
      if(error.code==='EEXIST') {
        const [from,to]=await Promise.all([fs.stat(stage,{bigint:true}),fs.stat(output,{bigint:true})]);
        if(!from.ino||from.ino!==to.ino||from.dev!==to.dev) throw Error('EEXIST: output belongs to another file; no overwrite');
      } else if(['ENOTSUP','EOPNOTSUPP','EPERM','EINVAL','ENOSYS'].includes(error.code)) {
        await fs.copyFile(stage,output,constants.COPYFILE_EXCL);
      } else throw error;
    }
    if(await digest(output)!==checked.sha256) throw Error('Destination differs from the verified export');
    const result={ok:true,status:'completed',exportId:job.id,outputPath:output,...checked,sourceSavedStatePreserved:true,nativeAcceptance:false};
    await writeRecord(path.join(job.recordDir,'completed.json'),result);
    await this.release(job);
    // Only these files were created by this export. Small operation records
    // remain in the user's temporary directory for a later client.
    for(const f of [stage,job.source,job.receipt]) await fs.rm(f,{force:true}).catch(()=>{});
    await fs.rmdir(job.dir).catch(()=>{});
    return result;
  }
}
