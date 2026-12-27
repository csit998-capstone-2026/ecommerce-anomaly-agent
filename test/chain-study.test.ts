import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tally,checkSaved,rowsForDemo} from '../scripts/chain-study.ts';
import {blank} from '../scripts/chain/check.ts';

const ok={...blank(),tasks:1,completed:1,status:'completed',reads:4,index:4,work:116,
  business:'x',context:'body',answers:'a',citations:[1,0,1],joint:false,path:'iu iv io is'};
const local={...ok,reads:5,scan:1,work:285,rejected:1,recovered:1,repairs:1,path:'iu! iv su io is'};
const first={...blank(),tasks:1,failed:1,status:'failed',reads:2,index:2,work:58,rejected:1,path:'iu! iv'};
const retry={...ok,index:3,scan:1,work:256,path:'su iv io is'};
const rows:any=[{id:'control',mode:'clean',local:ok},
  {id:'control',mode:'early',local,restart:[first,retry]},
  {id:'control',mode:'blocked',local:{...first,blocked:1,repairs:1}}];

test('R379: compare only paired methods with their full failed first read; never merge gates, clean controls or slots',()=>{
  const {paired,byMode}=tally(rows);
  assert.deepEqual(paired,{cells:1,local:{reads:5,work:285},restart:{reads:6,work:314},fewer:1,tied:0,more:0});
  assert.equal(byMode.blocked.local.blocked,1);
  assert.equal(byMode.blocked.local.failed,1);
  assert.equal(byMode.early.local.completed,1);
  assert.equal(byMode.clean.local.reads,4);
  assert.equal(byMode.early.paired.restart.work,314);
  const two=rowsForDemo(rows);
  assert.deepEqual(two.map((d:any)=>d.mode),['early','blocked']);
  assert.deepEqual(two[0]!.steps,['销量 · 索引 · 核对不符','访客 · 索引 · 通过','销量 · 扫描 · 通过','支付订单 · 索引 · 通过','库存 · 索引 · 通过']);
  assert.match(two[1]!.outcome,/审批.*未执行.*隔离/);
  assert.ok(!JSON.stringify(two).includes('control'));
});
test('R379/R381: reject a missing restart, reordered phases and false work ledger',()=>{
  for(const alter of [(x:any)=>delete x[1].restart,(x:any)=>x[1].restart.reverse(),
    (x:any)=>x[1].restart[1].answers='other',(x:any)=>x[1].local.work++,
    (x:any)=>x[2].local.reads--,(x:any)=>x[2].local.status='completed',
    (x:any)=>x[0].local.path='xx iv io is',(x:any)=>x.push(x[1])]){
    const changed=structuredClone(rows);alter(changed);assert.throws(()=>tally(changed),undefined,alter.toString());
  }
  const saved={source:{version:'a'},rows,summary:tally(rows)};
  checkSaved(saved,structuredClone(saved));
  for(const change of [(x:any)=>x.rows[2].local.path='iu iv',(x:any)=>x.summary.paired.local.reads--,
    (x:any)=>x.source.version='b',(x:any)=>x.rows.pop()]){
    const changed=structuredClone(saved);
    change(changed);assert.throws(()=>checkSaved(saved,changed));
  }
});
