import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runWindows} from '../scripts/residence/live.ts';
import {stamp,identify,windowPlan} from '../scripts/residence/plan.ts';
import {analyze,links,parseLog} from '../scripts/residence/review.ts';

test('R570–584: real three-tab short rehearsal checks eviction both sides of TTL, without reposting', {timeout:60_000},async()=>{
  const identity=stamp(await identify());
  const events:any[]=[];
  await runWindows('short',identity,async entry=>{events.push(structuredClone(entry))});
  assert.deepEqual(events.map(e=>e.tag),['header','opening','protected','after','closed']);
  const plan=windowPlan('short');
  const log=links(events);
  const audit=analyze(parseLog(log).events,plan,identity,true);
  assert.equal(audit.rounds,1);
  assert.deepEqual(events[1].codes,[200,410]);
  assert.deepEqual(events[2].codes,[410]);
  assert.deepEqual(events[3].codes,[404,200,404]);
  assert.equal(audit.totals.accepted,21);assert.equal(audit.totals.retainedKeys,20);
  assert.ok(audit.totals.reads>21&&audit.totals.reads===audit.totals.verified);
  assert.equal(audit.totals.reclaimed,2);
  assert.ok(events[3].lateAt-events[1].settled>=plan.ttl);
  assert.ok(events[2].protectedEnd-events[1].start<plan.ttl);
  assert.doesNotMatch(log,/idempotency|run-[0-9a-f]{8}|caseId|skuId|storeId|observationId|salesSummary|[0-9a-f]{8}-[0-9a-f]{4}-/i);
  assert.throws(()=>analyze(events,windowPlan('official'),identity,true));
  assert.throws(()=>analyze(events.slice(0,4),plan,identity,true));
  assert.equal(analyze(events.slice(0,3),plan,identity,false).rounds,0);
  const partial=[...events.slice(0,3),{tag:'stopped',length:2,step:'after'}];
  assert.equal(analyze(partial,plan,identity,false).final,'stopped');
  assert.throws(()=>analyze(partial,plan,identity,true));
  function replace(edit:(e:any[])=>void){
    const list=structuredClone(events);
    edit(list);
    list.at(-1).records=stamp(list.slice(1,-1));
    return analyze(list,plan,identity,true);
  }
  for(const edit of [(e:any[])=>e[2].codes=[404],(e:any[])=>e[1].stats.replayed++,
    (e:any[])=>e[3].keptHash='c'.repeat(64),(e:any[])=>e[1].countByTask.pop(),
    (e:any[])=>e[2].stats.protected=0,(e:any[])=>e[1].body='private',
    (e:any[])=>e[1].widths.reverse(),(e:any[])=>e[0].plan.ttl=600000]){
    assert.throws(()=>replace(edit));
  }
  const late=replace(e=>{e[3].end+=7000;e[3].lateAt+=7000});
  assert.equal(late.met,false);
  assert.ok(late.violations[0]!.issues.includes('late-schedule'));
});
