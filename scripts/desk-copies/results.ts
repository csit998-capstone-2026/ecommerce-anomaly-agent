import assert from 'node:assert/strict';

export const preload=64;
export const actions=['create','attach','start','finish'] as const;
export const orders=['prior','later','concurrent','part'] as const;
const limits=[0,1,3,4,5];
export type Mode='trial'|'observe';
export const size=(mode:Mode)=>mode==='trial'?16:64;
export function condition(n:number){
  assert.ok(Number.isInteger(n)&&n>=1&&n<=64);
  const i=n-1,block=Math.floor(i/16);
  const phase=(i+block)%4,order=orders[(Math.floor(i/4)+phase)%4]!;
  return {action:actions[phase]!,order,writer:(i%2+Number(phase>=2))%2,before:limits[phase]!,after:limits[phase+1]!,total:preload+n};
}
export function expected(completed:number,depth:number){
  assert.ok(Number.isSafeInteger(completed)&&completed>=0&&limits.includes(depth));
  return {items:completed+Number(depth>0),closed:completed+Number(depth===5),events:5*completed+depth,
    receipts:4*completed+limits.indexOf(depth),versions:3*completed+Math.min(depth,3),via:completed+Number(depth>=3)};
}
export const line=(data:unknown)=>JSON.stringify(data)+'\n';
const checked=(x:number)=>Number.isSafeInteger(x)&&x>=0;
const keys=(v:object,spec:string)=>assert.deepEqual(Object.keys(v).sort(),spec.split(' ').sort());
function groups(list:readonly string[]){
  return Object.fromEntries(list.map(v=>[v,{n:0,after:0}])) as Record<string,{n:number;after:number}>;
}
export function reviewRows(bytes:string,stamp:string,mode:Mode){
  assert.match(stamp,/^[a-f0-9]{64}$/);assert.ok(['trial','observe'].includes(mode));
  const lines=bytes.split('\n');assert.equal(lines.pop(),'');
  const n=size(mode),total=preload+n;
  assert.equal(lines.length,n+2);
  const records=lines.map(l=>{const v=JSON.parse(l);assert.equal(line(v),l+'\n');return v});
  const top=records.shift(),end=records.pop();
  assert.deepEqual(top,{kind:'start',mode,stamp});
  keys(end,'kind tasks reads items closed events requests busy');
  assert.equal(end.kind,'end');assert.equal(end.tasks,3*total);assert.equal(end.reads,18*total);
  assert.equal(end.items,total);assert.equal(end.events,5*total);assert.equal(end.closed,total);
  assert.ok(checked(end.busy)&&checked(end.requests)&&end.requests>=total*18+end.busy+2);
  const byOrder=groups(orders),byAction=groups(actions);
  let included=0,mid=0,historyChecks=0,receiptChecks=0,bindingChecks=0,retries=0,parallelAck=0;
  for(const [i,r] of records.entries()){
    const {n,when:w,depth,remaining,counts,reviewed,retries:busy,replay,saved,...rest}=r;
    assert.equal(n,i+1);assert.deepEqual(rest,condition(n));
    assert.ok(checked(busy)&&checked(remaining)&&remaining>0);
    assert.equal(saved,201);assert.equal(replay,200);
    keys(w,'call begin part copied done send ack verified');
    assert.ok(Object.values(w).every(v=>checked(v as number)));
    assert.ok(w.call<=w.begin&&w.begin<=w.part&&w.part<w.copied&&w.copied<=w.done&&w.done<=w.verified);
    assert.ok(w.send<w.ack&&w.ack<=w.verified);
    assert.ok(depth===r.before||depth===r.after);
    const now=Number(depth===r.after);
    if(r.order==='prior')assert.ok(w.ack<=w.call&&now);
    if(r.order==='later')assert.ok(w.send>=w.done&&!now);
    if(r.order==='concurrent'){
      assert.ok(w.begin<=w.send&&w.send<=w.part);
      parallelAck+=Number(w.ack<=w.copied);
    }
    if(r.order==='part'){
      assert.ok(w.part<=w.send&&w.ack<=w.copied);mid++;
    }
    assert.deepEqual(counts,expected(r.total-1,depth));
    assert.deepEqual(reviewed,{history:r.total,versions:r.total*3,receipts:r.total*4});
    for(const group of [byOrder[r.order]!,byAction[r.action]!]){group.n++;group.after+=now}
    included+=now;historyChecks+=reviewed.history;receiptChecks+=reviewed.receipts;
    bindingChecks+=reviewed.versions;retries+=busy;
  }
  assert.equal(retries,end.busy);
  return {mode,n,mid,parallelAck,included,historyChecks,receiptChecks,bindingChecks,orders:byOrder,actions:byAction,end};
}
