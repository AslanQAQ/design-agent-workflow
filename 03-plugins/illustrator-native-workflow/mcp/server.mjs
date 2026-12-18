import path from 'node:path';
import readline from 'node:readline';
import { createDispatcher } from './core.mjs';

if (!process.env.LOCALAPPDATA) {
  process.stderr.write('Missing LOCALAPPDATA; cannot locate Illustrator bridge configuration\n');
  process.exitCode=1;
} else {
  const dispatch=createDispatcher(path.join(process.env.LOCALAPPDATA,'IllustratorMCP','config.json'));
  const lines=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
  let queue=Promise.resolve();
  lines.on('line', line => {
    queue=queue.then(async()=>{
      let result;
      try {
        if(Buffer.byteLength(line,'utf8')>2000000) throw new Error('Request too large');
        result=await dispatch(JSON.parse(line));
      } catch {result={jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}};}
      if(result) process.stdout.write(JSON.stringify(result)+'\n');
    }).catch(()=>{process.stderr.write('MCP request handler failed\n');});
  });
}
