import {test} from 'node:test';
import assert from 'node:assert/strict';
import {localDay,bucket,filterRows,description,rebaseDraft,allowedActions,formFrom} from '../scripts/followup/ui/rules.js';

const today='2027-01-08';
const src={storeId:'测试店',skuId:'Sku-P',cause:'traffic_decline',outcome:'investigate',changeRatio:-.914};
const items=['closed','pending','working','pending','working'].map((status,i)=>({
  id:i,status,due:[null,null,'2027-01-09',today,'2027-01-07'][i],note:'核实流量'+i,owner:'经手'+i,source:src}));
test('F07: date grouping is local, closed actions stop prompting, urgent issues first',()=>{
  assert.equal(localDay(new Date(2027,0,8,0,1)),today);
  assert.equal(localDay(new Date(2026,11,31,23,59)),'2026-12-31');
  assert.deepEqual(items.map(row=>bucket(row,today)),['closed','unset','future','today','late']);
  assert.equal(bucket({...items[0],due:'2026-01-01'},today),'closed');
  const ids=(args:any)=>filterRows(items,args,today).map(r=>r.id);
  assert.deepEqual(ids({}),[4,3,2,1,0]);
  assert.deepEqual(ids({status:'open'}),[4,3,2,1]);
  assert.deepEqual(ids({status:'working',when:'late'}),[4]);
  assert.deepEqual(ids({when:'today',text:' sKu-p '}),[3]);
  assert.deepEqual(ids({status:'pending',text:'测试店'}),[3,1]);
  assert.deepEqual(ids({text:'经手0'}),[0]);
  assert.deepEqual(ids({text:'核实流量2'}),[2]);
  assert.equal(items[0]!.id,0);
});
test('F02/F03: cause never leaks into a suspended or screened decision, form derives only eligible transitions',()=>{
  assert.match(description(src),/访客/);
  for(const outcome of ['joint','normal','incomparable','uncertain'])assert.doesNotMatch(description({...src,outcome}),/访客/);
  assert.deepEqual(allowedActions('pending'),['start','note']);
  assert.deepEqual(allowedActions('working'),['note','finish']);
  assert.deepEqual(allowedActions('closed'),['reopen']);
  const base={action:'finish',note:'已核实',owner:'经手',due:today};
  assert.equal(formFrom(base).due,null);
  assert.equal(formFrom({...base,action:'start'}).due,today);
  assert.equal(formFrom({...base,action:'note',due:''}).due,null);
});
test('F05: preserve typed notes and intentional edits, inherit latest metadata, never auto-close across a conflict',()=>{
  const old={owner:'甲',due:'2027-01-03',status:'pending'};
  const current={owner:'乙',due:'2027-01-08',status:'working'};
  const draft={...old,action:'start',note:'一条没有保存的记录'};
  assert.deepEqual(rebaseDraft(old,current,draft),{owner:'乙',due:today,action:'note',note:draft.note});
  const custom={...draft,action:'finish',owner:'丙',due:''};
  assert.deepEqual(rebaseDraft(old,current,custom),{owner:'丙',due:'',action:'note',note:draft.note});
  assert.equal(rebaseDraft(old,{...current,status:'closed'},custom).action,'reopen');
});
