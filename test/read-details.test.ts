import {test} from 'node:test';
import {buildDashboard} from '../src/server.ts';
import {loadBusinessDataset,createJsonReadOnlyTools} from '../src/data/json-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import assert from 'node:assert/strict';
import {readDetails,budgetDetails,matchesRun,taskError} from '../web/runtime-ui.js';

function job(){
  const runId='run-12345678-1234-4567-8901-123456789abc';
  return {runId,status:'failed',inputVersion:'a'.repeat(64),failureCode:'inconsistent',
    progress:{reads:4,blocked:1},integrity:{checked:4,verified:2,rejected:2,unresolved:1,recovered:1},
    readTrail:{omitted:0,entries:[
      {n:1,metric:'units_sold',state:'mismatch',route:'index',us:0},
      {n:2,metric:'visitors',state:'verified',route:'index',us:37},
      {n:3,metric:'units_sold',state:'verified',route:'scan',us:1250},
      {n:4,metric:'price',state:'mismatch',route:'scan',us:200},
      {n:5,metric:'price',state:'approval',route:null,us:null}]}};
}
test('R396/R399: mixed recovery, approval and unrecovered names are kept distinct, private errors never shown',()=>{
  const view=readDetails(job());
  assert.equal(view.rows.length,5);
  assert.match(view.heading,/4 次.*1 次未执行/);
  assert.match(view.note,/1 项.*恢复.*1 项.*未.*未发布/);
  assert.deepEqual(view.rows.map((e:any)=>e.duration),['0 μs','37 μs','1.25 ms','200 μs','']);
  assert.equal(view.rows[2].route,'逐行扫描');
  assert.match(view.rows[4].state,/需审批.*未执行/);
  assert.doesNotMatch(JSON.stringify(view),/run-12345678|units_sold/);
  const bad={...job(),error:'CustomerSecret'};
  assert.match(taskError(bad),/保留原.*版本.*权限/);
  for(const failureCode of ['inconsistent','execution','tool_deadline','shutdown','queue_deadline','deadline','constructor','CustomerSecret'])
    assert.doesNotMatch(taskError({...bad,failureCode}),/CustomerSecret/);
});
test('R396: hide missing and inconsistent details without inventing a scan, hold or outcome',()=>{
  assert.equal(readDetails(null),null);
  for(const mutate of [
    (x:any)=>delete x.progress,(x:any)=>delete x.integrity,(x:any)=>delete x.readTrail,
    (x:any)=>x.readTrail.omitted++,(x:any)=>x.progress.reads++,(x:any)=>x.progress.blocked--,
    (x:any)=>x.readTrail.entries.reverse(),(x:any)=>x.readTrail.entries[1].route='bad',
    (x:any)=>x.readTrail.entries[0].state='running',(x:any)=>x.readTrail.entries[0].state='verified',
    (x:any)=>x.readTrail.entries[2].metric='paid_orders',(x:any)=>x.readTrail.entries[4].us=5,
    (x:any)=>x.readTrail.entries[4].route='adapter',(x:any)=>x.readTrail.entries[4].metric='constructor',
    (x:any)=>x.readTrail.entries[3].us=-1,(x:any)=>x.readTrail.entries[0].us=1.5,
    (x:any)=>x.readTrail.entries[3].metric=['price'],(x:any)=>x.readTrail.entries[0].n=2,
    (x:any)=>x.readTrail.entries[2].name='Private',(x:any)=>x.integrity.verified--,
    (x:any)=>x.integrity.recovered=0,(x:any)=>x.status='completed',(x:any)=>x.inputVersion='invalid',
    (x:any)=>x.runId='other',(x:any)=>x.readTrail.entries.length=0,(x:any)=>x.status='unrecognized',
  ]){
    const x=job();mutate(x);assert.equal(readDetails(x),null,mutate.toString());
  }
});
test('R395–396: unfinished work is not a timed result; capped trails must remain visibly partial',()=>{
  function run(state:string,status:string,us:number|null=null){
    return {...job(),progress:{reads:1,blocked:0},status,
      integrity:{checked:0,verified:0,rejected:0,recovered:0,unresolved:0},
      readTrail:{omitted:0,entries:[{n:1,metric:'price',route:'adapter',state,us}]}};
  }
  assert.match(readDetails(run('running','running')).rows[0].state,/读取中/);
  assert.equal(readDetails(run('running','failed')),null);
  assert.match(readDetails(run('unfinished','cancelled')).rows[0].state,/未返回/);
  assert.equal(readDetails(run('unfinished','running')),null);
  assert.equal(readDetails(run('unfinished','cancelled',1)),null);
  for(const end of ['error','aborted']){
    const view=readDetails(run(end,'failed',22));assert.equal(view.rows[0].duration,'22 μs');
  }
  const x=run('aborted','cancelled',200);
  x.progress.reads=34;x.readTrail.omitted=2;
  x.readTrail.entries=Array.from({length:32},(_,i)=>({...x.readTrail.entries[0]!,n:i+1}));
  assert.match(readDetails(x).note,/前 32 条.*2 条/);
  x.readTrail.entries.push({...x.readTrail.entries[0]!,n:33});
  x.progress.reads++;
  assert.equal(readDetails(x),null);
});
test('R398: distinguish selected full and summary entries from original evidence outside the prompt',async()=>{
  const view={evidence:['A','B','C'].map(evidenceId=>({evidenceId,cause:'stockout',polarity:'supports'})),
    contextBudgetTokens:32,context:{items:[{id:'C',mode:'summary',estimatedTokens:10,text:'短'},
      {id:'B',mode:'full',estimatedTokens:12,text:'长'}],omittedIds:['A'],estimatedTokens:22}};
  assert.deepEqual(budgetDetails(view).map((x:any)=>[x.id,x.mode,x.cost]),[['C','摘要',10],['B','全文',12],['A','未纳入',null]]);
  for(const change of [
    (x:any)=>x.context.estimatedTokens++,(x:any)=>x.context.items[1].id='A',(x:any)=>x.context.omittedIds=[],
    (x:any)=>x.contextBudgetTokens=21,(x:any)=>x.evidence[0].evidenceId='B',
    (x:any)=>x.context.items[0].mode='fake',(x:any)=>x.context.items[1].text='',
  ]){
    const changed=structuredClone(view);change(changed);assert.equal(budgetDetails(changed),null);
  }
  const empty={...view,context:{items:[],omittedIds:['A','B','C'],estimatedTokens:0},contextBudgetTokens:0};
  assert.ok(budgetDetails(empty).every((x:any)=>x.mode==='未纳入'));
  const base=job(),data=await loadBusinessDataset('examples/synthetic-stockout.json');
  const original=await diagnoseWithTools(data.diagnosisCase,createJsonReadOnlyTools(data));
  const board=buildDashboard(original);
  const completed={...base,...original.diagnosisCase,outcome:board.run.outcome,status:'completed',dashboard:board,
    report:{...original,...board.run,runId:base.runId,inputVersion:base.inputVersion}};
  assert.ok(matchesRun(base.runId,completed,base.inputVersion));
  for(const key of ['context','evidence','contextBudgetTokens','trace','tokenAccounting']){
    const broken={...completed,dashboard:{...completed.dashboard,[key]:null}};
    assert.ok(!matchesRun(base.runId,broken,base.inputVersion),key);
  }
});
