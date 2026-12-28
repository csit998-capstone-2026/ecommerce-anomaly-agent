import {test} from 'node:test';
import assert from 'node:assert/strict';
import {line} from '../scripts/desk-study/review.ts';
import {schedule,parse,validateTrial,rotation,closeSurvey,checkEndpoints,inspectReply} from '../scripts/media/inspect.ts';
const stamp='e'.repeat(64);
const when='2026-12-27T17:40:00.000Z';
function data(){
  const rows:any[]=[{kind:'header',mode:'watch',stamp,when,separate:true}];
  for(let n=0;n<91;n++){
    const blocks=rotation(4,n).map((i:number)=>({i,path:'same',checks:Array(5).fill('ok'),ms:5,
      session:{errors:0,busy:0,reopened:i%2?0:null,retried:i%2?0:null}}));
    rows.push({kind:'row',n,start:n*360000,wall:n*360000,ms:20,blocks});
  }
  rows.push({kind:'footer',items:Array.from({length:4},()=>({disk:'same',clean:true,stopped:true}))});
  return rows;
}
function encode(rows:any[]){
  let prev='0'.repeat(64),s='';
  for(const event of rows){
    const chunk=line(event,prev);
    s+=chunk;prev=JSON.parse(chunk).digest;
  }
  return s;
}
const review=(rows:any[])=>parse(encode(rows),stamp,'watch');
test('F130/F131: paired comparisons rotate the order and keep a full nine hours of wall and monotonic time',()=>{
  assert.deepEqual(schedule('watch'),{rounds:91,pause:360000,count:4});
  assert.deepEqual(schedule('trial'),{rounds:4,pause:0,count:2});
  assert.deepEqual(rotation(4,3),[3,0,1,2]);
  const a=review(data());
  assert.equal(a.span,32400000);assert.equal(a.status,'complete');
  assert.deepEqual(a.timing,[]);assert.equal(a.requests,1820);assert.equal(a.rounds,91);
  assert.deepEqual(a.pairs,[0,1].map(()=>({both:91,original:0,current:0,neither:0})));
  assert.equal(closeSurvey(a),a);
  for(const v of a.byServer){
    assert.equal(v.all,91);assert.equal(v.initialIssue,null);
    assert.deepEqual(v.matched,[91,91,91,91,91]);assert.equal(v.longest,0);
    assert.equal(v.lastEvent,'same');
  }
  const delayed=data();delayed.at(-2).start+=30001;
  assert.deepEqual(review(delayed).timing,[90]);
  const jump=data();jump[3].wall+=15001;
  assert.deepEqual(review(jump).timing,[2]);
  const early=data();early[2].start--;assert.throws(()=>review(early));
});
test('F132/F133: keep mismatches even on HTTP success, unavailable telemetry stays missing, disk audit is independent',()=>{
  const rows=data();
  for(const n of [1,2,3,6]){
    const old=rows[n+1].blocks.find((b:any)=>b.i===2);
    old.checks[1]='offline';old.session=null;old.checks[4]='changed';
  }
  const newer=rows[4].blocks.find((b:any)=>b.i===3);
  newer.checks[2]='different';newer.path='missing';
  const end=rows.at(-1).items[3];end.disk='unreadable';end.clean=false;
  const r=review(rows);
  assert.deepEqual(r.pairs[1],{both:87,original:0,current:3,neither:1});
  const a=r.byServer[2];
  assert.equal(a.all,87);assert.equal(a.initialIssue,1);assert.equal(a.longest,3);
  assert.equal(a.observedSpan,720000);assert.deepEqual(a.matched,[91,87,91,91,87]);
  assert.equal(a.errors.offline,4);assert.equal(a.errors.changed,4);
  assert.equal(r.byServer[3].lastEvent,'unreadable');assert.equal(r.byServer[3].missing,1);
  assert.equal(r.byServer[3].errors.different,1);
  assert.equal(r.status,'complete');
});
test('F134: incomplete, mixed, leaked and edited traces cannot be published as completed observations',()=>{
  const rows=data();
  for(const n of [1,2,11,92]){
    const partial=review(rows.slice(0,n));
    assert.equal(partial.status,'partial');assert.throws(()=>closeSurvey(partial));
  }
  const failed=review([...rows.slice(0,3),{kind:'failed'}]);
  assert.equal(failed.status,'failed');assert.throws(()=>closeSurvey(failed));
  const bytes=encode(rows);
  assert.throws(()=>parse(bytes.replace('"ms":5','"ms":9'),stamp,'watch'));
  assert.throws(()=>parse(bytes,stamp,'trial'));
  assert.throws(()=>parse(bytes,'a'.repeat(64),'watch'));
  assert.throws(()=>validateTrial(review(rows)));
  for(const change of [
    (a:any[])=>a[0].separate=false,(a:any[])=>a[6].n++,(a:any[])=>a[1].blocks[0].path='/private',
    (a:any[])=>a[4].blocks.reverse(),(a:any[])=>a[5].blocks[1].checks.push('ok'),
    (a:any[])=>a[2].blocks[1].session=null,(a:any[])=>a[3].blocks[2].session.errors++,
    (a:any[])=>a[8].blocks[1].checks[2]='credentials',(a:any[])=>a[2].blocks[0].session.retried=2,
    (a:any[])=>a[6].blocks[0].ms=34,(a:any[])=>a[2].blocks[2].key=stamp,
    (a:any[])=>a.at(-1).items.pop(),(a:any[])=>a.at(-1).items[1].disk='ok',
    (a:any[])=>a.push({kind:'failed'})]){
    const bad=data();change(bad);assert.throws(()=>review(bad));
  }
});
test('F132: compare each baseline and the receipt key without exposing responses in the observation',()=>{
  const receipt={id:'hidden',revision:1,replayed:true};
  const history=[{id:'hidden',owner:'private',revision:1,source:{runId:'protected'}}];
  const target={runId:'protected',id:'hidden',key:stamp,report:{quantity:135},history,current:true,since:when};
  const responses:any[]=[
    {status:200,data:{runId:'protected',status:'completed',report:target.report}},
    {status:200,data:{totals:{items:1,closed:0,events:1},session:{written:1,errors:0,busy:0,reopened:2,retriedReads:1,since:when}}},
    {status:200,data:{count:1,items:history}},{status:200,data:{history}},
    {status:200,key:stamp,data:receipt}];
  const value=checkEndpoints(target,responses);
  assert.deepEqual(value.checks,Array(5).fill('ok'));assert.equal(value.session.reopened,2);
  for(const [i,patch] of [
    [0,{data:{...responses[0].data,report:{quantity:134}}}],
    [1,{data:{...responses[1].data,session:{...responses[1].data.session,written:2}}}],
    [1,{data:{...responses[1].data,session:{...responses[1].data.session,since:when.replace('17:40','17:41')}}}],
    [2,{data:{items:history,count:2}}],[3,{data:{history:[]}}],[4,{key:'0'.repeat(64)}],[4,{data:{...receipt,revision:2}}]
  ] as const){
    const bad=structuredClone(responses);Object.assign(bad[i],patch);
    const v=checkEndpoints(target,bad);
    assert.equal(v.checks[i],'different');assert.equal(v.checks.filter((x:string)=>x==='ok').length,4);
    assert.doesNotMatch(JSON.stringify(v),/hidden|private|protected|quantity/);
  }
  for(const [code,expected] of [['LEDGER_CHANGED','changed'],['STORAGE_UNAVAILABLE','offline'],['LEDGER_BUSY','busy'],['secret','status']]){
    assert.equal(inspectReply({status:503,data:{code}}),expected);
  }
  assert.equal(inspectReply(null),'network');assert.equal(inspectReply({status:404}),'status');
});
