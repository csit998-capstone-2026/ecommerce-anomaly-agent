import assert from 'node:assert/strict';
import {test} from 'node:test';
import {buildSupplementPlan} from '../src/runtime/supplements.ts';
import {businessOutcome} from '../src/runtime/business-state.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {parseUniqueJson,fileText} from '../src/runtime/input-format.ts';
import {parseCsv,metricValue} from '../web/daily-csv.js';
import {planSheetFill,reviewSheet} from '../web/review-sheet.js';
import {runDiagnosis} from '../scripts/standalone/engine.js';
import {reopen} from '../scripts/standalone/report.js';
import {lesson} from '../scripts/local-update/lesson.ts';
import {simulateStock} from '../scripts/stock-order/branches.js';
import {reconcile,decimal} from '../scripts/local-update/daily.js';
import {deskCheck,sourcePath,filledChecklist} from '../scripts/stock-desk/contract.js';
const {input,csv,version}=lesson();
const api={fileText,reopen,buildSupplementPlan,parseUniqueJson,parseCsv,metricValue,diagnoseWithTools,businessOutcome,
  browserVersion:versionOf,decimal,reconcile,simulateStock,planSheetFill,reviewSheet};
const report=await runDiagnosis({input,inputVersion:version},version);
const plan=buildSupplementPlan(report,version);
const {runId,diagnosisCase:d,outcome}=report;
const scope={href:'/api/runs/'+runId+'/report',id:runId,version,sku:d.skuId,store:d.storeId,before:d.baselineWindow,
  after:d.anomalyWindow,outcome};
const job={runId,inputVersion:version,report,supplementPlan:plan,status:'completed',outcome};
const fields=plan.slots.map(({observedDate,metric})=>({observedDate,metric}));
const file=(v:unknown)=>new Blob([JSON.stringify(v)]);
const packet={type:'sheet',job:file(job),scope,fields,sheet:new Blob([csv])};
test('I22–26 same published report drives both the desktop branch and six native inventory cells',async()=>{
  assert.equal(sourcePath(scope),'/api/runs/'+runId);
  const result=await deskCheck(api,packet);
  assert.equal(result.selected.length,6);
  assert.deepEqual(result.selected.map((r:any)=>r.line),[18,19,20,21,22,23]);
  const trial=await deskCheck(api,{...packet,type:'stock',sheet:undefined});
  assert.deepEqual(trial,await simulateStock(api,report));
  const template=filledChecklist(api,scope,fields,result);
  assert.doesNotMatch(template,/青岸|随行杯|仓库|day-/);
  assert.equal(parseCsv(template).length,7);
  const checked=planSheetFill(template,job,{});
  assert.deepEqual(Object.keys(checked.fills),fields.map(x=>x.observedDate+'|stock_on_hand'));
  assert.ok(Object.values(checked.fills).every(v=>v==='0'));
  const one=await deskCheck(api,{...packet,sheet:new Blob([csv.split('2024-10-14')[0]!.split('\n').slice(0,-1).join('\n')])});
  assert.equal(one.selected.length,1);
  const smaller=filledChecklist(api,scope,fields,one);
  assert.equal(parseCsv(smaller).length,7);
  assert.equal(planSheetFill(smaller,job,{}).blanks,5);
  assert.deepEqual(await deskCheck(api,{type:'verify',scope,fields,job:file(job)}),{ok:true});
});
test('I22,24 reject replacement, successor, altered plan, missing identifier, duplicate JSON or changed verdict',async()=>{
  for(const changes of [{runId:'other'},{status:'running'},{successorRunId:runId},{outcome:'normal'},
    {inputVersion:'0'.repeat(64)},{report:{...report,recommendation:'fake'}},
    {supplementPlan:{...plan,total:9}},{supplementPlan:{...plan,slots:[...plan.slots].reverse()}}])
    await assert.rejects(()=>deskCheck(api,{...packet,job:file({...job,...changes})}));
  for(const changes of [{sku:'not-our-product'},{version:'1'.repeat(64)},{store:'other'},
    {before:d.anomalyWindow},{after:d.baselineWindow},{outcome:'incomparable'},{href:'https://elsewhere.test/'},{id:'../'}])
    await assert.rejects(()=>deskCheck(api,{...packet,scope:{...scope,...changes}}));
  for(const fields2 of [[],[...fields].reverse(),[...fields,{observedDate:'2017-01-01',metric:'price'}],
    fields.map((f,i)=>i?f:{...f,metric:'other'})])
    await assert.rejects(()=>deskCheck(api,{...packet,fields:fields2}));
  for(const href of [scope.href+'?x',scope.href+'#x','/api/runs/'+runId+'/report/','//localhost/'+runId])
    assert.throws(()=>sourcePath({...scope,href}));
  const duplicate='{"outcome":"normal",'+JSON.stringify(job).slice(1);
  for(const change of [{job:new Blob([duplicate])},{type:'publish'},{sheet:new Blob(['a'.repeat(1048577)])}])
    await assert.rejects(()=>deskCheck(api,{...packet,...change}));
});
test('I24–25 no conflicting source, out-of-scope position, rounded number, reordered field or untrusted text can be converted',async()=>{
  const valid=await deskCheck(api,packet);
  const bad=await deskCheck(api,{...packet,sheet:new Blob([csv.replace('10-19,482','10-19,1')])});
  assert.equal(bad.count,1);
  assert.throws(()=>filledChecklist(api,scope,fields,bad));
  const first=valid.selected[0];
  for(const a of [[first,first],[...valid.selected].reverse(),[],[{...first,position:6}],[{...first,line:0}],
    ...['=3','1,2','100000000000000000000','-1','2.2','<i>','1e2','0.000000000000000000001'].map(value=>[{...first,value}])])
    assert.throws(()=>filledChecklist(api,scope,fields,{...valid,selected:a}));
  assert.throws(()=>filledChecklist(api,scope,[...fields].reverse(),valid));
  assert.throws(()=>filledChecklist(api,{...scope,version:'1'.repeat(64)},fields,valid));
  assert.throws(()=>filledChecklist({...api,planSheetFill:()=>({fills:{}})},scope,fields,valid));
});

test('I25 retain decimal prices exactly and reject a value that would silently round during template transfer',async()=>{
  const prices=fields.map(f=>({...f,metric:'price'}));
  const stamp=JSON.stringify([sourcePath(scope),version,prices.map(x=>x.observedDate+'|price')]);
  const convert=(value:string)=>filledChecklist(api,scope,prices,{stamp,selected:[{position:0,line:2,value}],count:0,conflicts:[]});
  assert.ok(convert('0.00000004').includes('0.00000004'));
  for(const value of ['298.0100000000000000001','7999999999999999.49','0.00000000000000000000000000000000000000000000107'+'0'.repeat(4)])
    assert.throws(()=>convert(value));
});

test('I30 bound response bytes before holding an entire oversized record in memory',async()=>{
  const {boundedRecord}=await import('../scripts/stock-desk/contract.js');
  let releases=0;
  const make=(chunks:number[],headers?:Record<string,string>)=>{
    const entries=chunks.map(n=>new Uint8Array(n));
    return new Response(new ReadableStream({
      pull(c){const b=entries.shift();if(b)c.enqueue(b);else c.close()},
      cancel(){releases++}
    },{highWaterMark:0}),{headers});
  };
  assert.equal((await boundedRecord(make([2,1,4]),7)).size,7);
  assert.equal((await boundedRecord(make([2,1,4],{'content-length':'100','content-encoding':'gzip'}),7)).size,7);
  await assert.rejects(boundedRecord(make([3,2,4,1]),8),/过大/);
  await assert.rejects(boundedRecord(make([3,3,5,2],{'content-length':'6'}),6),/过大/);
  await assert.rejects(boundedRecord(make([1],{'content-length':'512'}),6),/过大/);
  assert.equal(releases,3);
  await assert.rejects(boundedRecord(make([]),5),/为空/);
  await assert.rejects(boundedRecord(new Response(null),5));
  await assert.rejects(boundedRecord(make([3],{'content-length':'6'}),6),/不完整/);
});
