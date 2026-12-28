import {hash} from 'node:crypto';
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {renderService,verifyPackage} from './service-board.ts';
import {reviewTrial,trialKeys,type Trial} from './long-run-review.ts';
import {compareReports,freshReports} from './service-replay.ts';

type Raw=Partial<Record<Trial,Buffer>>;
type Pins=Record<Trial,string>;
type References=Awaited<ReturnType<typeof freshReports>>;
type Pair={json:string;html:string};
const digest=(v:Buffer|string)=>hash('sha256',v);

export async function buildPublication(bytes:Raw,reference:References,pins?:Pins):Promise<Pair>{
  const keys=trialKeys.filter(k=>Object.hasOwn(bytes,k));
  assert.ok(keys.length>0&&keys.length===Object.keys(bytes).length);
  const preview=pins===undefined;
  const validated=preview?await Promise.all(keys.map(k=>reviewTrial(k,bytes[k]!))):await verifyPackage(bytes,pins);
  const batches=validated.map(x=>{
    const payload=bytes[x.trial]!;
    const comparison=x.finished<13?null:compareReports(reference,payload.subarray(0,payload.length-x.trailingBytes),x.trial==='current');
    return {...x,comparison};
  });
  const html=renderService(batches,{preview});
  const json=JSON.stringify({format:'service-run-review-1',preview,batches},null,2)+'\n';
  return {html,json};
}
const checksums=({html,json}:Pair)=>JSON.stringify({
  'service-long.json':digest(json),'service-check.html':digest(html),
},null,2)+'\n';

const createFile=(path:string,text:string)=>writeFile(path,text,{flag:'wx',mode:0o600});
export async function stage(dir:string,output:Pair,write=createFile){
  // Directory creation claims this output. A failed write can leave a diagnostic
  // fragment but never the closing file needed to accept it as a package.
  await mkdir(dir,{recursive:false,mode:0o700});
  await write(join(dir,'service-long.json'),output.json);
  await write(join(dir,'service-check.html'),output.html);
  await write(join(dir,'checksums.json'),checksums(output));
}
export async function verifyOutputs(dir:string,output:Pair){
  const manifest=await readFile(join(dir,'checksums.json'),'utf8');
  assert.equal(manifest,checksums(output));
  for(const file of ['service-long.json','service-check.html'])
    assert.equal(digest(await readFile(join(dir,file))),JSON.parse(manifest)[file]);
}

async function main(){
  const [mode,dir,...args]=process.argv.slice(2);
  if(mode!=='--preview'||!dir||!args.length||args.length%2!==0)
    throw Error('Usage: --preview new-folder trial file.ndjson [trial file.ndjson ...]');
  const raw:Raw={};
  for(let i=0;i<args.length;i+=2){
    const trial=args[i] as Trial;
    assert.ok(trialKeys.includes(trial)&&!Object.hasOwn(raw,trial));
    raw[trial]=await readFile(args[i+1]!);
  }
  const data=await buildPublication(raw,await freshReports());
  await stage(dir,data);
  await verifyOutputs(dir,data);
  console.log('Preview only',dir,Object.keys(raw).length,'trials. Successful reports compared independently.');
}
if(import.meta.main)await main();
