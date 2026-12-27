import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import {runs,capacityView,dayView,repeatView,material,assemble,page} from '../scripts/ledger-publication.ts';
import {identity} from '../scripts/desk-study.ts';
import {signature} from '../scripts/desk-midnight.ts';

const read=(file:string)=>readFile('eval/results/'+file+'.ndjson','utf8');

test('F83: include every measured round and the capacity decision, split ordinary and restart time',async()=>{
  const raw=await read('desk-capacity'),stamp=(await identity('original')).digest;
  const v=capacityView(raw,stamp,'capacity');
  assert.equal(v.rows.length,500);
  assert.deepEqual(v.stats.regular,{n:480,p50:104,p95:140,min:95,max:191});
  assert.deepEqual(v.stats.restart,{n:20,p50:424,p95:473,min:415,max:568});
  assert.equal(v.stats.primary,500);
  assert.equal(v.summary.totals.winnerA,250);assert.equal(v.summary.totals.winnerB,250);
  assert.deepEqual(v.footer.statuses,[409,404,201]);
  assert.equal(v.rows[24]!.reopens,1);
  assert.equal(v.rows[0]!.winner,0);assert.equal(v.rows[1]!.winner,1);
  assert.equal(v.footer.events,2251);assert.equal(v.footer.verified,500);
  for(const bad of [raw.slice(0,-1),raw+' ',raw.replace('"winner":1','"winner":0'),raw.replace('"wall":10','"wall":11')])
    assert.throws(()=>capacityView(bad,stamp,'capacity'));
  assert.throws(()=>capacityView(raw,stamp,'long'));
  assert.throws(()=>capacityView(raw,'0'.repeat(64),'capacity'));
});

test('F84: never replace a real time issue with a clean controlled trial or remove a wrong selection',async()=>{
  const stamp=await signature('original'),target=Date.parse('2026-12-20T16:00:00.000Z');
  const day0='2026-12-20',day1='2026-12-21';
  const items:any[]=[{stage:'start',target,browser:'155.2.1',mode:'natural',digest:stamp},
    ...['early','before','after','restored'].map((stage,i)=>({stage,views:[0,1,2].map(j=>{
      const next=i>=2&&j!==2;return {at:target+[-3610000,-5000,5000,55000][i]!,day:next?day1:day0,
        counts:[2,Number(next),1,1],only:next?2:1,editor:true,filter:true,focus:true,visible:true,connection:j===1&&(i===1||i===2)};
    })})),{stage:'end',elapsed:3665000,unchanged:true,windows:[0,1,2].map(j=>({change:j===2?[]:[{at:target+20,day:day1}],
    lists:j===1?4:1,stats:j===1?118:122,failures:j===1?3:0,errors:0,other:0,writes:0}))}];
  function current(){return dayView(items.map(x=>JSON.stringify(x)+'\n').join(''),stamp)}
  const v=current();assert.equal(v.samples.length,4);assert.deepEqual(v.summary.lagMs,[20,20,null]);
  assert.equal(v.summary.status,'complete');
  items[5].windows[0].change[0].at=target-1;assert.equal(current().summary.status,'timing-failed');
  items[3].views[2].only=2;assert.equal(current().summary.status,'functional-failed');
  items[0].mode='controlled';assert.throws(current);items[0].mode='natural';items.pop();assert.throws(current);
});
test('F82–85: the page and machine results share pinned rows, sample counts and a fixed offline manifest',async()=>{
  const raw=await runs(),m=await material(raw),summary=assemble(m),html=await page(m);
  assert.deepEqual(summary,JSON.parse(await readFile('eval/results/ledger-review.json','utf8')));
  assert.equal(html,await readFile('offline/ledger-review.html','utf8'));
  assert.match(html,/connect-src 'none'/);assert.doesNotMatch(html,/\.innerHTML|\beval\s*\(|\bfetch\(|localStorage|sessionStorage|127\.0\.0\.1|followup\.sqlite/);
  assert.ok(Buffer.byteLength(html)<420000);
  for(const tag of ['style','script']){
    const block=html.match(new RegExp('<'+tag+'>([\\s\\S]+?)</'+tag+'>'))?.[1];
    assert.ok(block);assert.ok(html.includes(tag+"-src 'sha256-"+hash('sha256',block,'base64')+"'"));
  }
  for(const [k,v] of Object.entries(raw)){
    await assert.rejects(material({...raw,[k]:v+' '}));
    const edited={...raw} as any;delete edited[k];await assert.rejects(material(edited));
  }
  await assert.rejects(material({...raw,other:'none'}));
  assert.equal(summary.contention.n,480);assert.equal(summary.capacity.totals.items,500);
});

test('F82: distinguish the second summary from a second full trace, do not allow edited totals',async()=>{
  const result=JSON.parse(await readFile('eval/results/desk-repeat.json','utf8'));
  assert.equal(repeatView(result,result.signature).retention,'summary');
  for(const edit of [
    (x:any)=>x.retention='verified-trace',(x:any)=>x.totals.reads++,(x:any)=>x.byMethod.fresh.maker++,
    (x:any)=>x.byPair[2].now.changed.toA++,(x:any)=>x.byPair[4].turn.n--,(x:any)=>x.decision.bound=true
  ]){
    const v=structuredClone(result);edit(v);assert.throws(()=>repeatView(v,result.signature));
  }
});

test('F59/F85: the natural observation is visible and agrees with all 12 snapshots and counters',async()=>{
  const raw=await read('day-change');
  const logs=raw.trimEnd().split('\n').map(x=>JSON.parse(x));
  const published=JSON.parse(await readFile('eval/results/ledger-review.json','utf8'));
  const proof=dayView(raw,await signature('original'));
  assert.equal(published.input.day,hash('sha256',raw));
  assert.deepEqual(proof.samples,logs.slice(1,-1));
  assert.deepEqual(published.day,{...proof.summary,unchanged:logs.at(-1).unchanged});
  assert.equal(logs[0].mode,'natural');
  assert.equal(published.day.requests.length,3);
  assert.equal(proof.samples.flatMap(x=>x.views).length,12);
});

test('F114–118: page uses every checked copy sample and the signature used by direct verification',async()=>{
  const {copyLock,validate}=await import('../scripts/copy-study.ts');
  const trace=await read('desk-copies');
  const pin=(await readFile('eval/results/desk-copies.sha256','utf8')).trim();
  const summaries=await material(await runs());
  assert.deepEqual(summaries.copies.rows,trace.trim().split('\n').slice(1,-1).map(row=>JSON.parse(row)));
  const checked=validate(trace,await copyLock('original'),pin);
  assert.deepEqual(assemble(summaries).copies,checked);
  assert.equal(assemble(summaries).input.copies,pin);
  assert.equal(checked.mid,16);
  assert.equal(checked.receiptChecks,24704);
});
