import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createSession} from '../scripts/standalone/session.js';
import {engineBundle} from '../scripts/standalone/build.ts';
import {runDiagnosis} from '../scripts/standalone/engine.js';
import {reopen} from '../scripts/standalone/report.js';

const text=await readFile('data/mock-v1/files/examples/sample-02.json','utf8');
const csv=await readFile('examples/store-round.csv','utf8');
const doc=(s:string)=>new Blob([s]);
const bind=(r:any)=>({runId:r.runId,inputVersion:r.inputVersion});
const input={type:'input',file:doc(text)};
const entry='scripts/standalone/session.js';

test('L06/L15: one worker executes a confirmed snapshot once even under duplicate delivery, and never runs after clear',async()=>{
  const events:any[]=[];let starts=0,release!:()=>void;
  const barrier=new Promise<void>(f=>{release=f});
  const w=createSession((e:any)=>events.push(e),async(...args:Parameters<typeof runDiagnosis>)=>{
    starts++;await barrier;return runDiagnosis(...args)
  });
  const v=await w.perform(input);
  assert.equal(v.phase,'preview');assert.equal(v.summary.observationCount,JSON.parse(text).observations.length);
  assert.equal(v.synthetic,true);assert.equal(starts,0);
  await assert.rejects(w.perform({type:'start',inputVersion:v.inputVersion.slice(1)}));
  const cmd={type:'start',inputVersion:v.inputVersion};
  const same=Array.from({length:12},()=>w.perform(cmd));
  await assert.rejects(w.perform({type:'start',inputVersion:'a'.repeat(64)}));
  await assert.rejects(w.perform({type:'open',file:doc(text)}));
  assert.equal(starts,1);release();
  const views=await Promise.all(same);
  const r=views[0];
  assert.equal(r.phase,'diagnosed');
  assert.equal(r.outcome,'investigate');assert.equal(r.lead,'traffic_decline');assert.equal(r.later,'stockout');
  assert.equal(r.reads.length,3);
  assert.equal(new Set(views.map(v=>v.runId)).size,1);
  assert.equal((await w.perform(cmd)).runId,r.runId);
  assert.equal(starts,1);
  assert.ok(events.length>=r.reads.length);
  assert.ok(events.every(e=>typeof e.kind==='string'&&!('detail' in e)&&!('observations' in e)));
  const out=await w.perform({type:'export',which:'report',...bind(r)});
  const restored=reopen(out);assert.equal(restored.runId,r.runId);
  assert.deepEqual(JSON.parse(await w.perform({type:'export',which:'input',...bind(r)})),JSON.parse(text));
  for(const operation of [{type:'export',which:'report'},{type:'question',text:'访客的证据有哪些？'},
    {type:'evidence',key:r.evidence[0].id},{type:'match',file:doc(text)}]){
    await assert.rejects(w.perform({...operation,...bind(r),runId:'wrong'}));
    await assert.rejects(w.perform({...operation,...bind(r),inputVersion:'wrong'}));
  }
  const answer=await w.perform({type:'question',...bind(r),text:'访客的证据有哪些？'});
  assert.ok(answer.referenceIds.length>0&&answer.topic);
  const pages=await w.perform({type:'evidence',key:answer.referenceIds[0],...bind(r)});
  assert.ok(pages.every((p:any)=>restored.observations[p.row-1].observedDate===p.date));
  assert.equal(pages.length,restored.evidence.find((e:any)=>e.evidenceId===answer.referenceIds[0]).observationIds.length);
  await assert.rejects(w.perform({type:'evidence',key:'fake',...bind(r)}));
  w.close();
  await assert.rejects(w.perform(cmd));await assert.rejects(w.perform(input));
});
test('L08/L12/L21: open an actual downloaded counter report without re-running it or gaining an input',async()=>{
  const example=JSON.parse(await readFile('examples/saved-round.json','utf8')).data.rows[2].report;
  example.trace[0].detail='CONFIDENTIAL_NOTE';
  const w=createSession(()=>assert.fail('no tool progress'),()=>assert.fail('cannot run a diagnosis'));
  const r=await w.perform({type:'open',file:doc(JSON.stringify(example))});
  assert.equal(r.phase,'archive');assert.equal(r.runId,example.runId);assert.equal(r.accounting,'provided-counter');
  assert.ok(!JSON.stringify(r).includes('CONFIDENTIAL_NOTE'));
  assert.equal('observations' in r,false);
  await assert.rejects(w.perform({type:'start',inputVersion:example.inputVersion}));
  await assert.rejects(w.perform({type:'export',...bind(r),which:'input'}));
  await assert.rejects(w.perform({type:'match',...bind(r),file:doc(text)}));
  const r2=JSON.stringify(await (async()=>{
    const z=createSession();
    const v=await z.perform(input);
    const m=await z.perform({type:'start',inputVersion:v.inputVersion});
    return JSON.parse(await z.perform({type:'export',which:'report',...bind(m)}));
  })());
  const next=createSession();
  const u=await next.perform({type:'open',file:doc(r2)});
  assert.equal(await next.perform({type:'match',file:doc(text),...bind(u)}),true);
  await assert.rejects(next.perform({type:'match',file:doc('wrong'),...bind(u)}));
});
test('L01–L04/L15: worker reads a bounded file once, requires explicit product and invalidates an earlier CSV preview',async()=>{
  const w=createSession();
  const a=await w.perform({type:'csv',file:doc(csv)});
  assert.equal(a.scopes.length,8);
  const b=await w.perform({type:'choose',index:1});
  assert.equal(b.skuId,'保温壶-02');
  const opts={...b.suggestion,sourceName:'合成店',updated:'2026-03-10T10:00',fetched:'2026-03-10T10:03',
    storeId:b.storeId,skuId:b.skuId,synthetic:true};
  const cmd={type:'preview',options:opts,index:1};
  const v=await w.perform(cmd);
  assert.equal(v.summary.scope.skuId,'保温壶-02');
  await assert.rejects(w.perform({...cmd,options:{...opts,sourceName:''}}));
  await assert.rejects(w.perform({type:'start',inputVersion:v.inputVersion}));
  await w.perform(cmd);await w.perform({type:'choose',index:2});
  await assert.rejects(w.perform({type:'start',inputVersion:v.inputVersion}));
  await assert.rejects(w.perform(cmd));
  await assert.rejects(w.perform({type:'choose',index:-1}));
  const big={size:1048577,text(){assert.fail('must reject before reading')}};
  for(const file of [big,doc(''),new Blob([new Uint8Array([250,251,253])])])
    await assert.rejects(createSession().perform({type:'input',file}));
});
test('L15: clearing a pending read or computation is terminal and late responses cannot change a session',async()=>{
  const w=createSession();
  let release!:(value:string)=>void;
  const value=new Promise<string>(r=>{release=r});
  const loaded=w.perform({type:'input',file:{size:text.length,text:()=>value}});
  w.close();release(text);await assert.rejects(loaded);
  const second=createSession(()=>second.close());
  const y=await second.perform(input);
  await assert.rejects(second.perform({type:'start',inputVersion:y.inputVersion}));
  const source=await engineBundle(entry);
  assert.ok(source.files.includes('src/runtime/continuation.ts'));
  assert.ok(source.files.includes('src/runtime/weekday-review.ts'));
  assert.ok(source.files.includes('src/runtime/publication.ts'));
  assert.ok(source.files.includes('src/algorithms/tool-gate.ts'));
  assert.ok(Buffer.byteLength(source.source)<400000);
});
