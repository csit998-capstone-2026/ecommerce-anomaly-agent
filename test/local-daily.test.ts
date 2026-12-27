import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseCsv,metricValue} from '../web/daily-csv.js';
import {fileText} from '../src/runtime/input-format.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {runDiagnosis} from '../scripts/standalone/engine.js';
import {createSession} from '../scripts/standalone/session.js';
import {buildSupplementPlan,applySupplement} from '../src/runtime/supplements.ts';
import {matchSheet,reconcile,decimal} from '../scripts/local-update/daily.js';
import {lesson} from '../scripts/local-update/lesson.ts';
const api={parseCsv,metricValue,fileText,buildSupplementPlan,browserVersion:versionOf};
const study=lesson(),{input,csv}=study;
const current=await runDiagnosis({input,inputVersion:versionOf(input)},versionOf(input));
const plan=buildSupplementPlan(current,current.inputVersion);
const form=(rows:string[]=plan.slots.map(()=>''))=>rows;
const from=(text:string,draft=form(),r=current,p=plan)=>reconcile(api,r,p,text,draft);
const {storeId,skuId}=input.diagnosisCase;
const key=storeId+','+skuId+',';
const head='store_id,sku_id,date,stock_on_hand\n';
const blob=(x:string)=>new Blob([x]);
const packet=()=>({type:'sheet',runId:current.runId,inputVersion:current.inputVersion,
  report:blob(JSON.stringify(current)),sheet:blob(csv),slots:plan.slots,draft:form()});

test('L69–70: one source sheet restores six actual zeros and matches the supplied files',async()=>{
  assert.equal(current.outcome,'uncertain');
  assert.deepEqual(JSON.parse(await readFile('examples/stock-gap.json','utf8')),input);
  assert.equal(await readFile('examples/stock-check.csv','utf8'),csv);
  assert.equal(plan.total,6);
  const v=from(csv);
  assert.deepEqual([v.selected.length,v.zero,v.stats.equal,v.stats.days,v.count],[6,6,22,28,0]);
  assert.deepEqual(v.selected.map(x=>x.position),[0,1,2,3,4,5]);
  assert.deepEqual(v.selected.map(x=>x.line),[18,19,20,21,22,23]);
  const body={...study.origin,entries:v.selected.map(x=>{
    const {metric,observedDate}=plan.slots[x.position];return {metric,observedDate,value:Number(x.value)};
  })};
  const next=applySupplement(input,plan,body),version=versionOf(next);
  const result=await runDiagnosis({input:next,inputVersion:version},version);
  assert.equal(result.salesSummary.changeRatio,current.salesSummary.changeRatio);
  assert.equal(result.outcome,'investigate');
  assert.equal(result.verification.initialCause??result.ranking[0].cause,'stockout');
  assert.equal(result.figures.stock.zeroDays,6);
});
test('L71–73: isolate other stores and dates, retain a real zero, respect draft values and count physical lines',()=>{
  const first=key+'2024-10-13,';
  const second=key+'2024-10-14,';
  const rows=[head.trim()+',price,ignore','"另一家店",'+skuId+',2024-10-13,-99,77,"注\n记"',
    storeId+',SKU-other,not-a-day,99999,66,private',key+'2024-09-26,900,0,outside',
    second+'000.00,unread,omitted',first+',6,unused',key+'2024-10-15,4,6,x'];
  const v=from('\uFEFF'+rows.join('\r\n'));
  assert.deepEqual(v.selected,[{position:1,line:6,value:'0'},{position:2,line:8,value:'4'}]);
  assert.deepEqual([v.stats.other,v.stats.outside,v.stats.days,v.stats.empty,v.stats.skipped,v.stats.extra],[2,1,3,1,1,1]);
  assert.doesNotMatch(JSON.stringify(v),/private|99999|omitted|SKU-other|另一家店|unused|unread/);
  const typed=form();typed[1]='0';const same=from(rows.join('\n'),typed);
  assert.equal(same.stats.kept,1);assert.equal(same.selected.length,1);
  typed[1]='1';const conflict=from(rows.join('\n'),typed);
  assert.equal(conflict.count,1);assert.equal(conflict.selected.length,0);
  assert.deepEqual(conflict.conflicts[0],{kind:'draft',line:6,date:'2024-10-14',metric:'stock_on_hand'});
  assert.equal(typed[1],'1');
  const changed=from(head+first+'0\n'+key+'2024-10-20,777777');
  assert.equal(changed.count,1);assert.deepEqual(changed.selected,[]);
  assert.equal(changed.conflicts[0].kind,'existing');
  assert.ok(!JSON.stringify(changed).includes('777777'));
});
test('L71–73: strict headers, exact identifiers, command-like values and numeric precision',()=>{
  for(const text of ['',head,head+'another,sku,2024-10-13,2',
    head+key+'2024-10-13,0\n'+key+'2024-10-13,1',head+key+'2024-02-31,0',
    'date,stock_on_hand\n2024-10-13,0',head.trim()+',可售库存\n'+key+'2024-10-13,0,1',
    head.replace('stock_on_hand','missing')+key+'2024-10-13,0',head+key+'2024-10-13,=2+2',
    head+key+'2024-10-13,0.2',head+key+'2024-10-13,1.00000000000000001',
    head+key+'2024-10-13,0,1',head+key+'2024-10-13,"0',head+key+'2024-10-13,-1'])
    assert.throws(()=>from(text),text);
  assert.throws(()=>from(head+key+'2024-10-13,0',[]));
  for(const raw of ['1e2','1.2345678912345678912345','+1','-0','Infinity','9'.repeat(400)])
    assert.throws(()=>decimal(api,raw,'price',1));
  assert.equal(decimal(api,'000.0000001','price',2),'0.0000001');
  assert.equal(decimal(api,'0003.4000','price',2),'3.4');
  assert.equal(decimal(api,'0','promotion_active',1),'0');
  assert.throws(()=>decimal(api,'2','promotion_active',1));
});
test('L74: one-shot worker verifies its report, plan, size and generation without revealing source text',async()=>{
  const test=m=>matchSheet(api,{createSession},m);
  const good=await test(packet());
  assert.equal(good.runId,current.runId);assert.equal(good.inputVersion,current.inputVersion);
  assert.deepEqual(good.result,from(csv));
  assert.doesNotMatch(JSON.stringify(good),/核实日报|营业记录|day-stock_on_hand|observationId|schemaVersion/);
  for(const bad of [{runId:'wrong'},{inputVersion:'wrong'},{type:'write'},{draft:[]},{slots:plan.slots.toReversed()},
    {sheet:new Blob([Uint8Array.of(255)])},{sheet:blob('x'.repeat(1048577))},{sheet:blob('')},
    {report:blob(JSON.stringify({...current,recommendation:'different'}))}])
    await assert.rejects(test({...packet(),...bad}));
});

test('L72–73: treat leading zero IDs as distinct, isolate conflicts and leave capped days pending',()=>{
  const long={...current,diagnosisCase:{...input.diagnosisCase,storeId:'001',skuId:'02',
    anomalyWindow:{start:'2024-10-11',end:'2025-02-25'}},observations:[],queriedMetrics:['stock_on_hand']};
  const first=buildSupplementPlan(long,long.inputVersion);
  assert.ok(first.total>60);
  const days=Array.from({length:72},(_,i)=>new Date(Date.UTC(2024,9,11+i)).toISOString().slice(0,10));
  const csv=head+'1,02,2024-10-11,500\n001,2,2024-10-11,777\n'+
    days.map((d,i)=>'001,02,'+d+','+i).reverse().join('\n');
  const selected=from(csv,Array(60).fill(''),long,first);
  assert.equal(selected.stats.other,2);assert.equal(selected.stats.later,12);
  assert.equal(selected.selected.length,60);assert.equal(selected.selected[0].value,'0');
  assert.equal(selected.selected[0].line,75);assert.equal(selected.selected[59].value,'59');
  long.observations=days.slice(0,9).flatMap(d=>[13,19].map(value=>({metric:'stock_on_hand',observedDate:d,
    value,status:'ok',sourceUpdatedAt:d+'T23:00:00Z'})));
  const second=buildSupplementPlan(long,long.inputVersion);
  const rejected=from(csv,Array(60).fill(''),long,second);
  assert.equal(rejected.count,9);assert.equal(rejected.conflicts.length,5);
  assert.ok(rejected.conflicts.every(row=>row.kind==='sources'));assert.equal(rejected.selected.length,0);
});
test('L75: the same full and single-column sheets agree for 32 controlled faults, including stale values',async()=>{
  const {casesFor}=await import('../scripts/market/generate.ts');
  const {maskedCase}=await import('../scripts/revision-pairs/cases.ts');
  const sample=casesFor('development',8);
  const names=['units_sold','visitors','stock_on_hand','price','paid_orders','promotion_active'];
  const rowFor=(d:any,fields:string[])=>['store_id,sku_id,date,'+fields.join(','),
    ...[...new Set<string>(d.observations.map(o=>o.observedDate))].map(k=>[d.diagnosisCase.storeId,d.diagnosisCase.skuId,
      k,...fields.map(m=>d.observations.find(o=>o.observedDate===k&&o.metric===m).value)].join(','))].join('\n');
  const modes=new Set<string>();let n=0;
  for(let i=0;i<32;i++){
    const {input:x,mask}=maskedCase(sample,i*3);
    const version=versionOf(x),r=await runDiagnosis({input:x,inputVersion:version},version);
    const list=buildSupplementPlan(r,version);
    if(!list.total)continue;
    const one=from(rowFor(mask.original,[mask.rows[0].metric]),[''],r,list);
    const all=from(rowFor(mask.original,names),[''],r,list);
    assert.deepEqual(one.selected,all.selected);assert.equal(one.selected.length,1);
    assert.equal(Number(one.selected[0].value),mask.rows[0].value);
    modes.add(mask.reason);n++;
  }
  assert.ok(n>=24);assert.equal(modes.size,4);
});
