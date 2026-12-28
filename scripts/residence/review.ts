import assert from 'node:assert/strict';
import {digest,rotate,stamp,type Plan} from './plan.ts';
type Stage='opening'|'protected'|'after';
type Frame={start:number;settled:number;openEnd:number;protectedAt:number;protectedEnd:number;lateAt:number;end:number};
export function timing(p:Plan,n:number,x:Frame){
  const fields=[x.start,x.settled,x.openEnd,x.protectedAt,x.protectedEnd,x.lateAt,x.end];
  if(fields.some(v=>!Number.isSafeInteger(v)||v<0))return ['invalid-time'];
  const warnings:string[]=[];
  if(!fields.every((v,i)=>!i||fields[i-1]!<=v))warnings.push('time-order');
  if(Math.abs(x.start-p.interval*n)>p.tolerance)warnings.push('start-schedule');
  if(x.openEnd-x.start>p.initialLimit)warnings.push('opening-slow');
  if(Math.abs(x.protectedAt-p.interval*n-p.recheck)>p.tolerance)warnings.push('protected-schedule');
  if(Math.abs(x.lateAt-p.interval*n-p.recover)>p.tolerance)warnings.push('late-schedule');
  if(x.protectedEnd-x.start>=p.ttl)warnings.push('protected-age');
  if(x.lateAt-x.settled<p.ttl)warnings.push('late-age');
  return warnings;
}
export function expected(n:number,stage:Stage,reads:number){
  const completed=(n+1)*21;
  const late=stage==='after';
  return {accepted:completed,completed,retained:20,evictions:completed-20,protected:late?0:2,
    reclaimed:22*n+(late?2:0),retainedKeys:20,found:n*2+(late?2:1),
    gone:n*2+(stage==='opening'?1:2),unknown:n+Number(late),failed:0,cancelled:0,
    replayed:0,reads,verified:reads,calls:reads};
}
export function windowStats(actual:Record<string,number>,n:number,stage:Stage,reads:number){
  const {activeJoins:a,reportJoins:b,...checks}=actual;
  assert.ok(Number.isSafeInteger(a)&&Number.isSafeInteger(b)&&a! >= 0&&b! >= 0&&a! + b! === n+1);
  assert.deepEqual(checks,expected(n,stage,reads));
}
export function encode(i:number,previous:string,event:unknown){
  return JSON.stringify({i,previous,event})+'\n';
}
export function links(events:unknown[]){
  let prior='start',out='';
  for(const [i,event] of events.entries()){
    const line=encode(i,prior,event);
    out+=line;prior=digest(line);
  }
  return out;
}
export function parseLog(text:string,partial=false){
  const chunks=text.split('\n'),last=chunks.pop()!;
  const trailingBytes=Buffer.byteLength(last);
  if(!partial)assert.equal(trailingBytes,0);
  let previous='start';
  const events=chunks.map((chunk,i)=>{
    const {event}=JSON.parse(chunk);
    const line=encode(i,previous,event);
    assert.equal(digest(chunk+'\n'),digest(line),'Line order, encoding or linkage changed');
    assert.ok(event&&typeof event.tag==='string');
    previous=digest(line);
    return event;
  });
  assert.ok(events.length>0);
  return {events,trailingBytes};
}
const hex=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function keys(o:object,text:string){assert.deepEqual(Object.keys(o).sort(),text.split(' ').sort())}
function wall(start:number,when:string,at:number){
  assert.equal(when,new Date(when).toISOString());
  assert.ok(Number.isSafeInteger(at)&&at>=0);
  return Math.abs(Date.parse(when)-start-at);
}
function latency(ms:number[]){
  const list=ms.toSorted((a,b)=>a-b);
  const by=(q:number)=>list.length?list[Math.ceil(q*list.length)-1]:null;
  return {median:by(.5),p95:by(.95),max:by(1)};
}
export function analyze(events:any[],plan:Plan,identity:string,complete:boolean){
  const [head,...rest]=events;
  keys(head,'tag when plan identity node browser');
  assert.equal(head.tag,'header');
  assert.equal(head.identity,identity);assert.ok(hex(identity));
  assert.deepEqual(head.plan,plan);
  assert.match(head.node,/^v\d+\.\d+\.\d+$/);assert.match(head.browser,/^\d+(\.\d+){3}$/);
  const start=Date.parse(head.when);
  assert.equal(wall(start,head.when,0),0);
  let final='running',phase='header';
  if(rest.at(-1)?.tag==='closed'){
    const footer=rest.pop();
    keys(footer,'tag identity length records');
    assert.equal(footer.identity,identity);
    assert.equal(footer.length,rest.length);assert.equal(footer.length,plan.rounds*3);
    assert.equal(footer.records,stamp(rest));final='closed';
  }else if(rest.at(-1)?.tag==='stopped'){
    const footer=rest.pop();
    keys(footer,'tag length step');assert.equal(footer.length,rest.length);
    assert.ok(['opening','protected','after','closing'].includes(footer.step));
    assert.equal(footer.step,['opening','protected','after'][rest.length%3]==='opening'&&
      rest.length===plan.rounds*3?'closing':['opening','protected','after'][rest.length%3]);
    final='stopped';
  }
  if(complete)assert.equal(final,'closed');
  assert.ok(rest.length<=plan.rounds*3);
  let count=0,reads=0,wallDeviation=0,last=-1,start0=-1,maxGapError=0;
  const first:number[]=[],retained:number[]=[],violations:{index:number;issues:string[]}[]=[];
  const templates=new Map<number,number>();
  const seen=new Set<string>();
  let current:any,previous:any,prevStart=-1;
  for(const [index,event] of rest.entries()){
    const n=Math.floor(index/3),stage=(['opening','protected','after'] as const)[index%3]!;
    assert.deepEqual([event.n,event.tag],[n,stage]);
    phase=stage;
    const common='tag when n stats ';
    let left:number,right:number;
    if(stage==='opening'){
      keys(event,common+'start settled openEnd data countByTask widths codes firstMs keptHash');
      assert.deepEqual(event.codes,[200,410]);
      assert.deepEqual(event.widths,rotate(n).widths);
      assert.ok(hex(event.data)&&!seen.has(event.data)&&hex(event.keptHash));seen.add(event.data);
      assert.ok(Array.isArray(event.countByTask)&&event.countByTask.length===21);
      for(const [slot,calls] of event.countByTask.entries()){
        assert.ok(Number.isSafeInteger(calls)&&calls>=1&&calls<=10);
        const family=slot===0?n%6:slot===1?(n+3)%6:(n+slot)%6;
        if(templates.has(family))assert.equal(templates.get(family),calls);
        templates.set(family,calls);
        reads+=calls;
      }
      left=event.start;right=event.openEnd;
      assert.ok(Number.isSafeInteger(event.settled)&&left<=event.settled&&event.settled<=right);
      assert.ok(Number.isSafeInteger(event.firstMs)&&event.firstMs>=0&&event.firstMs<=right-left);
      if(start0<0)start0=left;
      current=event;
    }else if(stage==='protected'){
      keys(event,common+'protectedAt protectedEnd codes');
      assert.deepEqual(event.codes,[410]);
      left=event.protectedAt;right=event.protectedEnd;
      previous=event;
    }else{
      keys(event,common+'lateAt end codes keptMs keptHash');
      assert.deepEqual(event.codes,[404,200,404]);
      assert.equal(event.keptHash,current.keptHash);
      left=event.lateAt;right=event.end;
      assert.ok(Number.isSafeInteger(event.keptMs)&&event.keptMs>=0&&event.keptMs<=right-left);
      const issues=timing(plan,n,{...current,...previous,...event});
      if(prevStart>=0){
        const error=Math.abs(current.start-prevStart-plan.interval);
        maxGapError=Math.max(maxGapError,error);
        if(error>plan.tolerance)issues.push('interval');
      }
      if(issues.length)violations.push({index:n,issues});
      prevStart=current.start;
      first.push(current.firstMs);retained.push(event.keptMs);count++;
    }
    windowStats(event.stats,n,stage,reads);
    if(index){
      const prev=rest[index-1].stats;
      assert.ok(event.stats.activeJoins>=prev.activeJoins&&event.stats.reportJoins>=prev.reportJoins);
    }
    assert.ok(Number.isSafeInteger(right)&&right>=left&&left>=last);
    last=right;
    wallDeviation=Math.max(wallDeviation,wall(start,event.when,left));
  }
  return {mode:plan.mode,final,phase,planned:plan.rounds,rounds:count,events:rest.length,
    met:final==='closed'&&count===plan.rounds&&violations.length===0,
    span:last<0?0:last-start0,maxGapError,wallDeviation,violations,first:latency(first),retained:latency(retained),
    totals:rest.at(-1)?.stats??null};
}
