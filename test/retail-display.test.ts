import test from 'node:test';
import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {presentation,material,verifyFiles,published,stats,generate} from '../scripts/retail-display.ts';
import {calculate,comparisons} from '../scripts/retail/grade.ts';

test('W23–W25: every filter agrees with the archived group, both outcomes, exact matching and volume controls',async()=>{
  const dataset=await material();
  for(const phase of ['development','confirmation'] as const){
    const v=dataset[phase];
    assert.equal(v.totals.checked,phase==='development'?60980:182940);
    for(const group of ['main','sparse'] as const)for(const goal of ['both','total'] as const){
      const x=presentation(v,group,goal),source=v.totals[group];
      assert.deepEqual(x.population,source.overall.population);
      assert.equal(x.phase,phase);assert.equal(x.group,group);assert.equal(x.goal,goal);
      assert.equal(x.http.tasks,phase==='development'?200:600);
      const main=phase==='confirmation'&&group==='main'&&goal==='both';
      assert.deepEqual(x.gate,main?v.totals.decision:null);
      assert.equal(x.slots.length,phase==='development'?2:6);assert.equal(x.shops.length,10);
      for(const k of comparisons){
        const a=source.overall.methods[k],b=x.metrics[k];
        assert.deepEqual(b,{selected:a.n,correct:a[goal],...calculate(a,x.population,goal)});
      }
      assert.equal(x.matches.weight,source.overall.pairs.weight);
      assert.equal(x.metrics.pooled.selected,x.metrics.steady.selected);
      assert.equal(x.metrics.weighted.selected,x.metrics.total.selected);
      assert.equal(x.metrics.none.precision,null);
    }
  }
  assert.deepEqual(stats([]),{low:null,high:null,valid:0});
  assert.deepEqual(stats([.4,null,-.1,0]),{low:-.1,high:.4,valid:3});
});
test('W26–W28: proof verifies historical inputs and cannot swap development or temporally held-out results',async()=>{
  const raw=await published(),v=await verifyFiles(raw);
  for(const k of ['development','confirmation']){
    await assert.rejects(verifyFiles({...raw,[k]:raw[k].slice(1)}));
    await assert.rejects(verifyFiles({...raw,[k]:raw[k]+' '}));
  }
  await assert.rejects(verifyFiles({...raw,development:raw.confirmation}));
  await assert.rejects(verifyFiles({...raw,other:'unsolicited'}));
  assert.deepEqual(v.coverage,{all:60,unobserved:537,drops:25,usable:0,gaps:25});
  const html=await generate(v);
  assert.equal(html,await readFile('offline/sales-evidence.html','utf8'));
  assert.ok(Buffer.byteLength(html)<280000);
  assert.match(html,/connect-src 'none'/);
  assert.doesNotMatch(html,/FOODS_|HOUSEHOLD_|HOBBIES_|run-|127\.0\.0|\.innerHTML|\beval\s*\(|\bfetch\s*\(|localStorage|sessionStorage/);
  for(const tag of ['style','script']){
    const bytes=html.match(new RegExp('<'+tag+'>([\\s\\S]+?)</'+tag+'>'))?.[1]!;
    assert.ok(html.includes(tag+"-src 'sha256-"+hash('sha256',bytes,'base64')+"'"));
  }
});
