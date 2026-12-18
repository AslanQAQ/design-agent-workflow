import fs from 'node:fs';
import path from 'node:path';

export function nativeDependencies(policy={}){
 const {python,axure,playwright,browser}=policy.nativeDependencies??{};
 const values={python,axure,playwright,browser};
 const missing=Object.entries(values).filter(([,p])=>typeof p!=='string'||!path.isAbsolute(p)||!fs.existsSync(p)).map(([name])=>name);
 return {ok:missing.length===0,...values,missing,automaticInstall:false};
}
