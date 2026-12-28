import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generate,brute,compareOne,stats,knownExample,scored} from '../scripts/onset-study.ts';
import {onsetSensitivity} from '../web/business-view.js';
import {validateBusinessDataset} from '../src/data/json-tools.ts';
import {readFile} from 'node:fs/promises';

test('R251: brute force includes adjustments to both averages and same-day shortcuts can miss earlier shifts',()=>{
  const d=(date:number)=>new Date(Date.UTC(2026,2,1+date)).toISOString().slice(0,10);
  const before=[...Array(14).fill(100)];before[2]=200;before[7]=200;
  const a={start:d(0),end:d(13)},b={start:d(14),end:d(15)};
  const rows=[...before,98,20].map((units_sold,i)=>({date:d(i),units_sold,metricStates:{units_sold:'ok'}}));
  const check=brute(a,b,rows),fast=onsetSensitivity(a,b,rows);
  assert.equal(check.original,d(15));
  assert.ok(check.changes.some(c=>c.excluded===d(1)&&c.after===d(14)));
  assert.ok(check.changes.some(c=>c.excluded===d(3)&&c.after===d(14)));
  assert.deepEqual(check.changes,fast.changes);
  const trial=compareOne(a,b,rows);
  assert.ok(trial!.flips>trial!.shortcut);
  assert.equal(trial!.slow,check.comparisons);
});

test('R252: the export is a known raw input with no decisions, pricing controls or gold label',async()=>{
  const example=knownExample();
  validateBusinessDataset(example);
  assert.equal(example.synthetic,true);
  assert.deepEqual(Object.keys(example).sort(),['diagnosisCase','observations','provenance','synthetic']);
  assert.ok(!JSON.stringify(example).includes('traffic_decline'));
  assert.deepEqual(JSON.parse(await readFile('examples/onset-review.json','utf8')),example);
  assert.equal(scored.length,9);
});

test('R253–254: deterministic six-condition calendar design, strict oracle, early-versus-late work counts',()=>{
  const samples=[...generate(2)];
  assert.equal(samples.length,2*4*2*6);
  assert.deepEqual(samples,[...generate(2)]);
  const rows=samples.map(({baseline,anomaly,series})=>compareOne(baseline,anomaly,series)!);
  const summary=stats(rows);
  assert.equal(summary.cases,samples.length);
  assert.equal(summary.baselineDays,(14+35+91+182)*2*2*6);
  assert.ok(summary.slow>0&&summary.fast>0&&summary.building>0);
  for(const [i,sample] of samples.entries())if(sample.mode==='zero'){
    assert.equal(rows[i]!.original,sample.anomaly.start);
    assert.equal(rows[i]!.slow,rows[i]!.baselineDays+1);
    assert.equal(rows[i]!.flips,0);
  }
});
