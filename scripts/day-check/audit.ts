import assert from 'node:assert/strict';

export type Mode='natural'|'controlled';
export const iso=(t:number)=>new Date(t).toISOString().slice(0,10);
const hour=3600_000;
export function nextBoundary(t:number){
  const target=Date.parse(iso(t)+'T16:00:00Z');
  assert.ok(target-t>=hour,'Start before 15:00 UTC to observe at least one hour');
  return target;
}
const fields=(o:object,s:string)=>assert.deepEqual(Object.keys(o).sort(),s.split(' ').sort());
const count=(n:number)=>Number.isSafeInteger(n)&&n>=0;
const stages=['start','early','before','after','restored','end'];
export function audit(raw:string,stamp:string,mode:Mode){
  const lines=raw.split('\n');
  const tail=lines.pop()!;
  assert.ok(lines.length>0&&lines.length<=stages.length);
  const records=lines.map((v,i)=>{
    const row=JSON.parse(v);
    assert.equal(v,JSON.stringify(row));
    assert.equal(row.stage,stages[i]);
    return row;
  });
  const info=records[0],{target,browser}=info;
  fields(info,'stage mode target digest browser');
  assert.ok(['natural','controlled'].includes(mode));
  assert.ok(count(target)&&new Date(target).toISOString()===iso(target)+'T16:00:00.000Z');
  assert.equal(info.mode,mode);assert.match(stamp,/^[0-9a-f]{64}$/);
  assert.equal(info.digest,stamp);assert.match(browser,/^\d+(\.\d+){2,3}$/);
  const day0=iso(target),day1=iso(target+8*hour);
  const issues:string[]=[],timing:string[]=[],lagMs:(number|null)[]=[];
  const check=(ok:boolean,name:string)=>{if(!ok)issues.push(name)};
  const time=(ok:boolean,name:string)=>{if(!ok&&mode==='natural')timing.push(name)};
  for(let i=1;i<Math.min(records.length,5);i++){
    const step=records[i];fields(step,'stage views');assert.equal(step.views.length,3);
    for(const [j,w] of step.views.entries()){
      const tag=step.stage+'/'+j,shifted=i>=3&&j!==2;
      fields(w,'at day counts only editor filter visible focus connection');
      assert.ok(count(w.at)&&typeof w.day==='string'&&/^\d{4}-\d\d-\d\d$/.test(w.day)&&count(w.only));
      assert.ok(Array.isArray(w.counts)&&w.counts.length===4&&w.counts.every(count));
      for(const key of ['editor','filter','focus','visible','connection'])assert.equal(typeof w[key],'boolean');
      check(w.day===(shifted?day1:day0),tag+' day');
      check(w.counts.join(',')===[2,Number(shifted),1,1].join(',')&&w.only===(shifted?2:1),tag+' due');
      check(w.editor&&w.filter&&w.focus&&w.visible,tag+' context');
      check(w.connection===(j===1&&(i===2||i===3)),tag+' network');
      if(i===1)time(target-w.at>=hour&&target-w.at<=16*hour,tag+' duration');
      else time(Math.abs(w.at-target-([0,0,-5000,5000,55000][i]!))<=2000,tag+' sample');
    }
  }
  if(lines.length!==6||tail.length)return {status:'unfinished',lines:lines.length,issues,timing};
  const end=records[5];fields(end,'stage elapsed unchanged windows');
  assert.equal(typeof end.unchanged,'boolean');
  check(end.unchanged,'unexpected changes');
  assert.equal(end.windows.length,3);
  if(mode==='natural')assert.ok(count(end.elapsed));
  else assert.equal(end.elapsed,null);
  for(const [j,w] of end.windows.entries()){
    fields(w,'change lists stats failures errors other writes');
    for(const key of ['lists','stats','failures','errors','other','writes'])assert.ok(count(w[key]));
    assert.ok(Array.isArray(w.change));
    for(const event of w.change){
      fields(event,'at day');assert.ok(count(event.at));assert.match(event.day,/^\d{4}-\d\d-\d\d$/);
    }
    const span=records[4].views[j].at-records[1].views[j].at;
    time(Math.abs(end.elapsed-span)<=3000,j+' wall');
    check(w.writes+w.errors+w.other===0,j+' unexpected');
    if(j===1)check(w.failures>=2&&w.lists>=2&&w.stats>=1,j+' offline');
    else check(w.failures===0&&w.lists===1&&w.stats>=1,j+' online');
    time(Math.abs(w.stats+w.lists-1-span/30000)<=3,j+' probes');
    check(w.change.length===(j===2?0:1)&&w.change.every((r:{day:string})=>r.day===day1),j+' change');
    const lag=w.change.length?w.change[0].at-target:null;
    lagMs.push(mode==='natural'?lag:null);
    if(j!==2)time(lag!==null&&lag>=0&&lag<=2000,j+' boundary');
  }
  const status=issues.length?'functional-failed':timing.length?'timing-failed':mode==='controlled'?'controlled':'complete';
  return {status,target:new Date(target).toISOString(),browser,elapsed:end.elapsed,lagMs,issues,timing,
    requests:end.windows.map(({change,...v}:{change:unknown})=>v)};
}
