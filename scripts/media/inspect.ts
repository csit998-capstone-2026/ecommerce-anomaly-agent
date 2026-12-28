import assert from 'node:assert/strict';
import {isDeepStrictEqual as equal} from 'node:util';
import {hash} from 'node:crypto';
import {line} from '../desk-study/review.ts';

export type Mode='watch'|'trial';
export function schedule(mode:Mode){
  assert.ok(mode==='trial'||mode==='watch');
  return mode==='trial'?{rounds:4,pause:0,count:2}:{rounds:91,pause:360000,count:4};
}
export const rotation=(count:number,n:number)=>Array.from({length:count},(_,k)=>(n+k)%count);
export const fields=['report','stats','list','history','receipt'];
const outcomes=['ok','changed','busy','offline','network','status','different'];
const count=(n:unknown)=>Number.isSafeInteger(n)&&Number(n)>=0;
const exact=(o:object,keys:string)=>assert.deepEqual(Object.keys(o).sort(),keys.split(' ').sort());
type Reply={status:number;data?:any;key?:string|null}|null;
type Session={errors:number;busy:number;reopened:number|null;retried:number|null};
type Basis={runId:string;id:string;key:string;report:object;history:object[];current:boolean;since:string};

export function inspectReply(r:Reply){
  if(!r)return 'network';
  if(r.status===200)return 'ok';
  if(r.status===503)switch(r.data?.code){
    case 'LEDGER_BUSY':return 'busy';
    case 'LEDGER_CHANGED':return 'changed';
    case 'STORAGE_UNAVAILABLE':return 'offline';
  }
  return 'status';
}
function valid(s:Session,current:boolean){
  return count(s.errors)&&count(s.busy)&&(current?
    count(s.reopened)&&count(s.retried)&&s.retried!<=s.reopened!:s.reopened===null&&s.retried===null);
}
export function checkEndpoints(b:Basis,inputs:Reply[]){
  assert.equal(inputs.length,fields.length);
  const receipt={id:b.id,revision:1,replayed:true};
  const session=inputs[1]?.data?.session;
  const summary:Session={errors:session?.errors,busy:session?.busy,
    reopened:b.current?session?.reopened:null,retried:b.current?session?.retriedReads:null};
  const checks=inputs.map((r,i)=>{
    const code=inspectReply(r);if(code!=='ok')return code;
    const d=r?.data;
    const same=i===0?d?.runId===b.runId&&d.status==='completed'&&equal(d.report,b.report):
      i===1?session?.written===1&&session.since===b.since&&valid(summary,b.current)&&
        equal(d.totals,{items:1,events:1,closed:0}):
      i===2?equal(d,{items:b.history,count:1}):
      i===3?equal(d,{history:b.history}):r?.key===b.key&&equal(d,receipt);
    return same?'ok':'different';
  });
  return {checks,session:checks[1]==='ok'?summary:null};
}

type Block={i:number;path:'same'|'changed'|'missing';checks:string[];session:Session|null;ms:number};
type End={disk:'same'|'changed'|'missing'|'unreadable'|'different';clean:boolean;stopped:boolean};
type Round={n:number;start:number;wall:number;ms:number;blocks:Block[]};
const ok=(b:Block)=>b.checks.every(x=>x==='ok');
function serverSummary(i:number,rows:Round[],end:End|undefined){
  const samples=rows.map(r=>r.blocks.find(b=>b.i===i)!);
  const errors:Record<string,number>=Object.fromEntries(outcomes.slice(1).map(x=>[x,0]));
  const matched=fields.map(()=>0);
  let longest=0,observedSpan=0,current=0,session:Session|null=null,initialIssue:number|null=null;
  let changed=0,missing=0,detached=0,all=0;
  for(const [n,b] of samples.entries()){
    if(b.path==='changed')changed++;
    if(b.path==='missing')missing++;
    if(b.path!=='same'&&b.checks.slice(1).every(x=>x==='ok'))detached++;
    for(const [k,x] of b.checks.entries()){
      if(x==='ok')matched[k]!++;else errors[x]!++;
    }
    if(ok(b)){all++;current=0}
    else{
      initialIssue??=n;current++;
      longest=Math.max(current,longest);
      observedSpan=Math.max(observedSpan,rows[n]!.start-rows[n+1-current]!.start);
    }
    if(b.session){
      if(session){
        for(const key of ['busy','errors','reopened','retried'] as const){
          if(b.session[key]!==null)assert.ok(b.session[key]!>=session[key]!);
        }
      }
      session=b.session;
    }
  }
  return {all,initialIssue,longest,observedSpan,matched,errors,session,missing,changed,detached,
    lastEvent:end?.disk??null,clean:end?.clean??null,stopped:end?.stopped??null};
}

export function parse(bytes:string,stamp:string,mode:Mode){
  const {rounds,pause,count:width}=schedule(mode);
  const records=bytes.split('\n'),partial=records.pop();
  assert.ok(records.length>=1&&records.length<=rounds+2);
  assert.match(stamp,/^[a-f0-9]{64}$/);
  let prev='0'.repeat(64),when='',failed=false,ends:End[]|undefined;
  const rows:Round[]=[],timing:number[]=[];
  for(const [index,raw] of records.entries()){
    const {event:e,digest}=JSON.parse(raw);
    assert.equal(line(e,prev),raw+'\n');prev=digest;
    if(index===0){
      exact(e,'kind mode stamp when separate');
      assert.equal(e.kind,'header');assert.equal(e.mode,mode);assert.equal(e.stamp,stamp);
      when=e.when;assert.equal(new Date(when).toISOString(),when);assert.equal(e.separate,mode==='watch');
      continue;
    }
    assert.ok(!failed&&!ends);
    if(e.kind==='failed'){exact(e,'kind');failed=true;continue}
    if(e.kind==='footer'){
      exact(e,'kind items');assert.equal(rows.length,rounds);
      assert.ok(Array.isArray(e.items)&&e.items.length===width);
      for(const item of e.items){
        exact(item,'disk clean stopped');
        assert.ok(['same','changed','missing','unreadable','different'].includes(item.disk));
        assert.equal(typeof item.clean,'boolean');assert.equal(typeof item.stopped,'boolean');
      }
      ends=e.items;continue;
    }
    exact(e,'kind n start wall ms blocks');
    assert.equal(e.kind,'row');assert.equal(e.n,rows.length);assert.ok(e.n<rounds);
    assert.ok(count(e.start)&&count(e.ms)&&Number.isSafeInteger(e.wall));
    const earlier=rows.at(-1);
    const drift=Math.abs(e.wall-e.start);
    if(earlier){
      const gap=e.start-earlier.start;
      assert.ok(gap>=pause&&gap>=earlier.ms);
      if(drift>15000||pause&&gap>pause+30000)timing.push(e.n);
    }else if(drift>15000||e.start>15000)timing.push(0);
    assert.deepEqual(e.blocks.map((b:Block)=>b.i),rotation(width,e.n));
    let used=0;
    for(const b of e.blocks){
      exact(b,'i path checks ms session');
      assert.ok(count(b.ms));used+=b.ms;
      assert.ok(['same','changed','missing'].includes(b.path));
      assert.ok(Array.isArray(b.checks)&&b.checks.length===fields.length&&b.checks.every((v:string)=>outcomes.includes(v)));
      if(b.checks[1]==='ok'){
        exact(b.session,'errors busy reopened retried');assert.ok(valid(b.session,b.i%2===1));
      }else assert.equal(b.session,null);
    }
    assert.ok(e.ms>=used);
    rows.push(e);
  }
  assert.ok(!partial||!failed&&!ends);
  const byServer=rotation(width,0).map(i=>serverSummary(i,rows,ends?.[i]));
  const pairs=rotation(width/2,0).map(k=>{
    const v={both:0,original:0,current:0,neither:0};
    for(const r of rows){
      const a=ok(r.blocks.find(b=>b.i===k*2)!),b=ok(r.blocks.find(b=>b.i===k*2+1)!);
      v[a?(b?'both':'original'):(b?'current':'neither')]++;
    }
    return v;
  });
  const span=rows.length?rows.at(-1)!.start-rows[0]!.start:0;
  return {mode,stamp,when,rounds:rows.length,status:failed?'failed':ends?'complete':'partial',span,timing,
    requests:rows.length*width*fields.length,byServer,pairs,digest:hash('sha256',bytes),
    stages:mode==='trial'?rows.map(r=>r.blocks.toSorted((a,b)=>a.i-b.i).map(({path,checks})=>({path,checks}))):[]};
}
type Report=ReturnType<typeof parse>;
export function closeSurvey(r:Report){
  assert.equal(r.mode,'watch');assert.equal(r.status,'complete');assert.equal(r.rounds,91);
  assert.ok(r.span>=32400000);return r;
}
export function validateTrial(r:Report){
  assert.equal(r.mode,'trial');assert.equal(r.status,'complete');
  for(const [n,blocks] of r.stages.entries()){
    const path=['same','missing','changed','same'][n];
    for(const b of blocks){assert.equal(b.path,path);assert.equal(b.checks[0],'ok')}
    const expect=['ok','offline','changed','ok'][n]!;
    assert.deepEqual(blocks[1]!.checks,['ok',expect,expect,expect,expect]);
  }
  assert.ok(r.byServer[1]!.session!.reopened!>=1);
  assert.ok(r.byServer.every(x=>x.lastEvent==='same'&&x.clean&&x.stopped));
  return r;
}
