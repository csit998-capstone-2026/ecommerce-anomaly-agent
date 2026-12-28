import assert from 'node:assert/strict';
import {versionOf} from '../../src/runtime/requests.ts';
import type {selection} from '../workbench-study.ts';
import {inFile} from './browser.ts';
import {service} from './service.ts';
import {digest,fresh,merge,questions,verifyPair,type Counts} from './compare.ts';

type Samples=Awaited<ReturnType<typeof selection>>;
type Receipt={chains:string[],family:string,totals:Counts};
const stride=(family:string)=>({market:13,historical:12,public:1})[family]!;
const full=[['market',1248],['historical',288],['public',60]] as const;
const shape=Object.keys(fresh()).sort();

export function verifyReceipt(result:any,expected:ReadonlyArray<ReadonlyArray<string|number>>=full){
  const total=fresh(),batches=new Set<string>();
  assert.equal(result.groups.length,expected.length);
  for(const [n,g] of result.groups.entries()){
    const t=g.totals as Counts;
    assert.deepEqual(Object.keys(t).sort(),shape);
    assert.ok(Object.values(t).every(k=>Number.isSafeInteger(k)&&k>=0));
    assert.deepEqual([g.family,t.pairs],expected[n]);
    const k=t.pairs;
    assert.ok(k>=2&&t.reads>=k);
    assert.deepEqual([t.reopens,t.confirmations,t.rejectedOrigins,t.rejectedReports,t.questions],[2*k,2*k,2*k,k,k*questions.length]);
    assert.ok(t.repeatedReads<t.reads&&t.selectedRows>=t.references&&t.countedRows>=t.countedRefs);
    assert.ok(t.estimatedKept>=t.references&&t.countedKept>=t.countedRefs);
    assert.equal(t.estimatedKept+t.estimatedOmitted,t.countedKept+t.countedOmitted);
    assert.ok(t.setChanged<=t.modeOrOrderChanged&&t.replyChanged>=t.reportChanged&&t.replyChanged<=questions.length*t.reportChanged);
    for(const v of [t.continued,t.screened,t.costChanged,t.modeOrOrderChanged,t.reportChanged])assert.ok(v<=k);
    assert.equal(g.chains.length,Math.ceil(k/stride(g.family)));
    for(const code of g.chains){
      assert.match(code,/^[a-f0-9]{64}$/);
      assert.ok(!batches.has(code));batches.add(code);
    }
    merge(total,t);
  }
  assert.deepEqual(result.totals,total);
  const summary={completed:total.pairs,reads:total.reads,repairs:total.repairs};
  assert.deepEqual(result.http,[summary,summary]);
  assert.equal(result.receipt,digest(result.groups));
}

export async function comparePaths(samples:Samples,options:{
  probe?:(observation:any)=>void;status?:(group:string,n:number)=>void
}={}){
  const one=await service(false);
  try{
    const two=await service(true);
    try{
      const totals=fresh(),groups:Receipt[]=[],versions=new Set<string>(),jobIds=new Set<string>();
      await inFile(async read=>{
        for(const {family,items} of samples){
          assert.ok(items.length>=2);
          const group:Receipt={family,chains:[],totals:fresh()};
          const data=[];
          for(const item of items)data.push(typeof item==='string'?await one.get(item):item);
          let buffer:string[]=[];
          for(const [i,input] of data.entries()){
            const version=versionOf(input);
            assert.ok(!versions.has(version));versions.add(version);
            try{
              const [h,c]=await Promise.all([one.issue(input),two.issue(input)]);
              const file=await read(input,data[(i+1)%data.length],c.report);
              const row={input,h,c,file};
              const pair=verifyPair(row);
              options.probe?.(row);
              for(const {runId} of [h.report,c.report,file.report]){
                assert.ok(!jobIds.has(runId));jobIds.add(runId);
              }
              buffer.push(pair.id);
              merge(group.totals,pair.totals);
              if(buffer.length===stride(family)||i===data.length-1){
                group.chains.push(digest(buffer));buffer=[];
              }
              if((i+1)%50===0||i+1===data.length)options.status?.(family,i+1);
            }catch(error){throw Error('Pair '+family+' '+(i+1)+' failed',{cause:error})}
          }
          merge(totals,group.totals);groups.push(group);
        }
      });
      const http=await Promise.all([one.check(totals),two.check(totals)]);
      const result={groups,totals,http,receipt:digest(groups)};
      verifyReceipt(result,samples.map(g=>[g.family,g.items.length]));
      return result;
    }finally{await two.close()}
  }finally{await one.close()}
}
