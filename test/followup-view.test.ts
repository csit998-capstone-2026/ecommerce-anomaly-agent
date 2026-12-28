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

import {execFileSync} from 'node:child_process';
import {untilTomorrow} from '../scripts/followup/ui/rules.js';
import {snapshotChanged,sameTotals,checkHistory} from '../scripts/followup/ui/transport.js';

test('F39/F45: use the next local date, including a short and a long day',()=>{
  assert.equal(untilTomorrow(new Date(2026,11,31,23,59,59,940)),60);
  const result=execFileSync(process.execPath,['--input-type=module','-e',`
    import {untilTomorrow} from './scripts/followup/ui/rules.js';
    console.log([new Date(2027,2,14),new Date(2027,10,7)].map(d=>untilTomorrow(d)/3600000).join(','));
  `],{env:{...process.env,TZ:'America/New_York'}}).toString();
  assert.equal(result.trim(),'23,25');
});

const example={
  ...items[3],id:'08a4d0de-34cb-414c-959f-b01dafba8714',revision:1,action:'create',at:'2026-12-20T13:11:43.000Z',
  source:{...src,runId:'run-08a4d0de-34cb-414c-959f-b01dafba8769',inputVersion:'a'.repeat(64),parentVersion:null,
    synthetic:true,baselineWindow:{start:'2026-10-01',end:'2026-10-08'},anomalyWindow:{start:'2026-10-09',end:'2026-10-15'}}
};
const newer={...example,revision:2,action:'start',status:'working',owner:'另一位'};
const closed={...newer,revision:3,action:'finish',status:'closed',due:null};

test('F41/F46: only accept a complete, append-only snapshot and stable identity, irrespective of JSON key order',()=>{
  const prior=[example],next=[newer];
  assert.ok(snapshotChanged(prior,{count:1,items:next}));
  assert.equal(snapshotChanged(prior,{count:1,items:[Object.fromEntries(Object.entries(example).reverse())]}),false);
  for(const payload of [null,{count:0,items:[]},{count:2,items:next},{count:2,items:[newer,newer]},
    ...[example,{...newer,owner:'不一样'},{...closed,source:{...src,skuId:'另一个商品'}},
      {...closed,source:{...example.source,storeId:'其他店'}},{...closed,due:'2026-11-31'},
      {...newer,id:'unknown'},{...newer,revision:0},{...newer,revision:201},{...newer,action:'__proto__'},
      {...newer,source:{...example.source,outcome:'normal'}}].map(row=>({count:1,items:[row]}))]){
    assert.throws(()=>snapshotChanged(next,payload),/台账/);
  }
  assert.ok(snapshotChanged(next,{count:1,items:[closed]}));
  assert.throws(()=>snapshotChanged([example],{count:1,items:[{...newer,source:{...example.source,skuId:'变更'}}]}));
});
test('F41/F43: runtime counts restart independently and cannot override committed item counts',()=>{
  const session={since:'2026-12-20T00:00:00Z',written:0,replayed:0,batches:0,batchReports:0,duplicates:0,conflicts:0,stale:0,busy:0,errors:0};
  const stats={session,limits:{items:500,revisions:200},totals:{items:1,events:3,closed:1}};
  assert.ok(sameTotals([closed],stats));
  assert.equal(sameTotals([example],stats),false);
  assert.equal(sameTotals([closed],{...stats,totals:{...stats.totals,closed:0}}),false);
  for(const corrupt of [null,{totals:stats.totals},{...stats,totals:{items:1,events:3}},
    {...stats,session:{...session,stale:-1}},{...stats,totals:{items:1,events:'3',closed:1}}]){
    assert.throws(()=>sameTotals([closed],corrupt),/台账/);
  }
});
test('F41/F42: a loaded history includes the previously observed revision and respects business transitions',()=>{
  const h=[example,newer,closed];
  assert.equal(checkHistory(example.id,h,newer),h);
  for(const bad of [h.slice(0,1),[example,closed],[{...example,id:'bad'},newer],[example,{...newer,note:'替换'}],
    [example,newer,{...closed,status:'working'}],[example,newer,{...closed,source:{...example.source,runId:'invalid'}}]]){
    assert.throws(()=>checkHistory(example.id,bad,newer),/台账/);
  }
});
