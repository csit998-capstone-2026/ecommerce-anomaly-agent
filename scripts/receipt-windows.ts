import assert from 'node:assert/strict';
import {open,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {digest,identify,rotate,sampleFor,sourceSet,stamp,windowPlan} from './residence/plan.ts';
import {analyze,encode,parseLog} from './residence/review.ts';
import {runWindows} from './residence/live.ts';
import {versionOf} from '../src/runtime/requests.ts';

const root='../eval/results/receipt-windows';
const record=fileURLToPath(new URL(root+'.ndjson',import.meta.url));
const sealed=fileURLToPath(new URL(root+'-plan.json',import.meta.url));

export async function createWriter(path:string){
  const fd=await open(path,'wx',0o600);
  let i=0,previous='start';
  return {
    async emit(event:unknown){
      const bytes=encode(i,previous,event);
      await fd.writeFile(bytes);
      await fd.sync();
      previous=digest(bytes);i++;
    },
    close:()=>fd.close(),
  };
}
export function compareSource(raw:string,source:unknown){
  assert.equal(digest(raw),digest(JSON.stringify(source)+'\n'),'Application, plan or study source changed');
}
export async function reviewReceiptWindows(path:string,complete:boolean){
  const current=await identify();
  compareSource(await readFile(sealed,'utf8'),current);
  const bytes=await readFile(path);
  const {events,trailingBytes}=parseLog(bytes.toString(),!complete);
  const report=analyze(events,windowPlan('official'),stamp(current),complete);
  const bank=await sourceSet();
  for(const row of events.filter(e=>e.tag==='opening')){
    const versions=Array.from({length:21},(_,i)=>versionOf(sampleFor(bank,row.n,i)));
    assert.deepEqual(row.widths,rotate(row.n).widths);
    assert.equal(row.data,stamp(versions));
  }
  return {sha256:digest(bytes),trailingBytes,...report};
}

if(import.meta.main){
  const [mode,path]=process.argv.slice(2);
  assert.ok(process.argv.length===3||mode==='--inspect'&&process.argv.length===4);
  assert.ok(['--register','--record','--check','--inspect','--short','--rotation'].includes(mode!));
  const current=await identify(),identity=stamp(current);
  if(mode==='--register'){
    await writeFile(sealed,JSON.stringify(current)+'\n',{flag:'wx'});
    console.log('Recorded protocol',identity);
  }else if(mode==='--short'||mode==='--rotation'){
    const result=await runWindows(mode==='--short'?'short':'rotation',identity,async e=>{
      if(e.tag==='after')console.log('Short round',e.n+1,e.stats.accepted,e.stats.reads);
    });
    console.log('Short test only',result);
    assert.ok(result.met);
  }else if(mode==='--record'){
    compareSource(await readFile(sealed,'utf8'),current);
    const writer=await createWriter(record);
    try{
      const result=await runWindows('official',identity,writer.emit);
      console.log('Measured session',result);
      if(!result.met)process.exitCode=2;
    }finally{await writer.close()}
  }else{
    const result=await reviewReceiptWindows(path??record,mode==='--check');
    console.log(mode,result);
    if(mode==='--check'&&!result.met)process.exitCode=2;
  }
}
