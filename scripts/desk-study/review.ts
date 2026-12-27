import assert from 'node:assert/strict';
import {hash} from 'node:crypto';

export type Mode='trial'|'capacity'|'long';
export function settings(mode:Mode){
  assert.ok(mode==='trial'||mode==='capacity'||mode==='long');
  return mode==='trial'?{limit:4,rotate:2,pause:0}:{limit:500,rotate:25,pause:mode==='long'?100_000:0};
}
export function percentile(all:number[],q:number){
  assert.ok(q>0&&q<=1&&all.length);
  return all.toSorted((a,b)=>a-b)[Math.ceil(q*all.length)-1]!;
}
const sha=(v:string)=>hash('sha256',v);
export function line(event:unknown,previous:string){
  const digest=sha(previous+'\n'+JSON.stringify(event));
  return JSON.stringify({event,digest})+'\n';
}
const integer=(v:unknown,min=0)=>Number.isSafeInteger(v)&&Number(v)>=min;
const fields=(v:object,keys:string)=>assert.deepEqual(Object.keys(v).sort(),keys.split(' ').sort());
export function readLog(text:string,stamp:string,mode:Mode){
  const {limit,rotate,pause}=settings(mode);
  const records=text.split('\n'),last=records.pop()!;
  assert.ok(records.length>=1&&records.length<=limit+2);
  let digest='0'.repeat(64),previous=-1,end=0,rows=0,final=false,failed=false;
  let when='',wallDeviation=0,items=0,events=0,closed=0,requests=0,busy=0,reopens=0,
    recoveries=0,historyChecks=0,tasks=0,reads=0,winnerA=0;
  const gaps:number[]=[],lengths:number[]=[],timing:number[]=[];
  for(const [idx,raw] of records.entries()){
    const row=JSON.parse(raw);
    const e=row.event;
    assert.equal(line(e,digest),raw+'\n');
    digest=row.digest;
    if(!idx){
      fields(e,'kind mode stamp when');
      assert.equal(e.kind,'header');assert.equal(e.mode,mode);
      assert.ok(/^[a-f0-9]{64}$/.test(stamp));assert.equal(e.stamp,stamp);
      when=e.when;assert.equal(new Date(when).toISOString(),when);
      continue;
    }
    assert.ok(!final&&!failed);assert.equal(e.n,idx);
    if(e.kind==='failed'){fields(e,'kind n');failed=true;continue}
    const footer=idx===limit+1;
    assert.equal(e.kind,footer?'footer':'row');
    fields(e,'kind n start wall ms requests busy tasks reads statuses items events closed historyChecks reopens recoveries '+
      (footer?'verified':'revision winner'));
    assert.ok(integer(e.start)&&integer(e.ms)&&Number.isSafeInteger(e.wall)&&e.start>=end);
    const gap=e.start-previous;
    if(previous>=0)gaps.push(gap);
    const drift=Math.abs(e.wall-e.start);
    wallDeviation=Math.max(wallDeviation,drift);
    if(drift>15000||previous>=0&&pause&&(gap<pause||gap>pause+10000))timing.push(idx);
    previous=e.start;end=e.start+e.ms;
    assert.ok(integer(e.busy)&&integer(e.requests,e.busy+(footer?4*limit+1:18)));
    assert.ok(integer(e.reads,e.tasks)&&e.reads<=e.tasks*12);
    if(!footer){
      rows++;
      assert.equal(e.tasks,3);assert.ok(e.winner===0||e.winner===1);
      if(e.winner===0)winnerA++;
      assert.deepEqual(e.statuses,[201,200,409,201,200,201,412,404,...idx%2?[]:[201]]);
      assert.equal(e.revision,idx%2?4:5);
      assert.equal(e.reopens,idx%rotate?0:1);assert.equal(e.recoveries,e.reopens*4);
      assert.equal(e.historyChecks,2);lengths.push(e.ms);
    }else{
      final=true;
      assert.equal(e.tasks,limit===500?1:0);
      assert.equal(e.verified,limit);assert.equal(e.reopens,2);
      assert.equal(e.recoveries,2*limit);assert.equal(e.historyChecks,2*limit);
      assert.deepEqual(e.statuses,limit===500?[409,404,201]:[201]);
    }
    assert.equal(e.items,rows);
    assert.equal(e.events,4*rows+Math.floor(rows/2)+Number(footer));
    assert.equal(e.closed,Math.floor(rows/2)+Number(footer));
    items=e.items;events=e.events;closed=e.closed;
    requests+=e.requests;busy+=e.busy;reopens+=e.reopens;recoveries+=e.recoveries;
    historyChecks+=e.historyChecks;tasks+=e.tasks;reads+=e.reads;
  }
  assert.ok(!last||!final&&!failed);
  const status=failed?'failed':!final?'unfinished':timing.length?'timing-failed':'complete';
  return {mode,status,when,rows,span:Math.max(previous,0),elapsed:end,footerMs:final?end-previous:null,
    minGap:gaps.length?Math.min(...gaps):null,maxGap:gaps.length?Math.max(...gaps):null,
    p50:rows?percentile(lengths,.5):null,p95:rows?percentile(lengths,.95):null,wallDeviation,timing,
    totals:{items,events,closed,requests,busy,reopens,recoveries,historyChecks,tasks,reads,winnerA,winnerB:rows-winnerA},
    digest:sha(text),tailBytes:Buffer.byteLength(last)};
}
export function locked(v:ReturnType<typeof readLog>){
  assert.equal(v.mode,'long');assert.equal(v.status,'complete');assert.equal(v.rows,500);
  assert.ok(v.span>=50_000_000);
  return v;
}
