import test from 'node:test';
import assert from 'node:assert/strict';
import {condition,expected,reviewRows} from '../scripts/desk-copies/results.ts';
const counts=expected;
const stamp='5'.repeat(64);
function records(){
  return Array.from({length:64},(_,i)=>{
    const n=i+1,r=condition(n),pre=r.total-1;
    const shifted=r.order==='later'?r.before:r.after;
    const [send,ack]={prior:[1,2],later:[15,18],concurrent:[5,14],part:[7,8]}[r.order];
    const when={call:3,begin:4,part:6,copied:10,done:14,send,ack,verified:30};
    return {n,...r,remaining:8,when,depth:shifted,counts:counts(pre,shifted),
      reviewed:{history:r.total,versions:r.total*3,receipts:r.total*4},
      saved:201,replay:200,retries:0};
  });
}
const final={kind:'end',tasks:384,reads:2304,items:128,closed:128,events:640,requests:4608,busy:0};
const bytes=(rows:any[]=records(),tail:object=final)=>[{kind:'start',mode:'observe',stamp},...rows,tail].map(x=>JSON.stringify(x)+'\n').join('');
test('F101–108: independently cross action, timing and endpoint, only count contained writes with an observed page',()=>{
  const r=reviewRows(bytes(),stamp,'observe');
  assert.equal(r.n,64);assert.equal(r.mid,16);assert.equal(r.included,48);
  assert.equal(r.historyChecks,6176);assert.equal(r.receiptChecks,24704);assert.equal(r.bindingChecks,18528);
  for(const m of Object.values(r.orders))assert.equal(m.n,16);
  for(const s of Object.values(r.actions))assert.equal(s.n,16);
  const seen=new Map<string,number>();
  for(const row of records()){
    const label=[row.action,row.order,row.writer].join('/');
    seen.set(label,(seen.get(label)??0)+1);
  }
  assert.equal(seen.size,32);
  assert.ok([...seen.values()].every(x=>x===2));
  assert.throws(()=>condition(0));assert.throws(()=>condition(65));
});
test('F101 F106: a receipt describes a complete command even when it created multiple entries',()=>{
  assert.deepEqual(counts(1,0),{items:1,events:5,closed:1,via:1,versions:3,receipts:4});
  assert.deepEqual(counts(1,3),{items:2,events:8,closed:1,via:2,versions:6,receipts:6});
  assert.throws(()=>counts(4,2));assert.throws(()=>counts(0,6));
});
test('F109 F112–113: misordered changes, truncated attachments and timing drift cannot be promoted to completed samples',()=>{
  for(const corrupt of [
    (v:any[])=>v.pop(),(v:any[])=>v.reverse(),(v:any[])=>v[0].reviewed.receipts--,
    (v:any[])=>v[0].after++,(v:any[])=>v[0].counts.closed++,(v:any[])=>v[0].writer=1-v[0].writer,
    (v:any[])=>v[1].when.copied=5,(v:any[])=>v[1].remaining=0,(v:any[])=>v[2].saved=200,
    (v:any[])=>v[3].replay=201,(v:any[])=>v[0].unwanted='private',
    (v:any[])=>v.find(x=>x.order==='part').when.ack=12,
    (v:any[])=>v.find(x=>x.order==='prior').when.send=12,
    (v:any[])=>v.find(x=>x.order==='later').when.send=1,
    (v:any[])=>v.find(x=>x.action==='attach').depth=2,
    (v:any[])=>{const r=v.find(x=>x.order==='later');r.depth=r.after;r.counts=counts(r.total-1,r.depth)}
  ]){
    const table=records();corrupt(table);assert.throws(()=>reviewRows(bytes(table),stamp,'observe'));
  }
  for(const diff of [{events:639},{tasks:382},{requests:2},{reads:2303},{busy:5}])
    assert.throws(()=>reviewRows(bytes(records(),{...final,...diff}),stamp,'observe'));
  assert.throws(()=>reviewRows(bytes(),stamp,'trial'));
  assert.throws(()=>reviewRows(bytes().trim(),stamp,'observe'));
  assert.throws(()=>reviewRows(bytes(),'6'.repeat(64),'observe'));
});

test('F109: binding the observation to the version, kept separate from a repeat',async()=>{
  const {validate,copyLock}=await import('../scripts/copy-study.ts');
  const {hash}=await import('node:crypto');
  const source=await copyLock();assert.match(source,/^[0-9a-f]{64}$/);
  const input=bytes().replace(stamp,source);
  const digest=hash('sha256',input);
  assert.equal(validate(input,source,digest).end.events,640);
  const r=records();r[0]!.when.verified++;
  assert.throws(()=>validate(bytes(r).replace(stamp,source),source,digest));
  assert.throws(()=>validate(input,'0'.repeat(64),digest));
});
