import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compareGaps,generateGapCases} from '../scripts/gap-study.ts';
import {missingAtOnset} from '../src/algorithms/onset-gap.ts';

test('R259: a 3-weekday by fault by independent signal matrix, counted once per re-export pair',()=>{
  const cases=[...generateGapCases()];
  assert.equal(cases.length,672);
  assert.equal(new Set(cases.map(c=>c.group)).size,336);
  const casesWithZero=cases.filter(c=>c.rows.some(r=>r.observedDate===c.day&&r.value===0));
  assert.ok(casesWithZero.length);
  for(const row of cases){
    const {rows,day,cause,expected,facts}=row;
    assert.deepEqual(missingAtOnset(day,cause,facts,rows),expected);
    assert.ok(facts.every(e=>e.observationIds.every(id=>rows.some(r=>r.observationId===id))));
  }
});
test('R260: when another source supplies one signal, only unresolved signals persist',()=>{
  const {summary,bySignal}=compareGaps();
  assert.equal(summary.groups,336);
  assert.equal(summary.orders,672);
  assert.deepEqual(summary.cited,{exact:336,extra:0,missed:0});
  assert.ok(summary.screened.exact>summary.causeOnly.exact);
  assert.ok(summary.screened.extra>0);
  assert.equal(summary.screened.missed,0);
  assert.equal(bySignal.both.screened.extra,0);
  assert.equal(bySignal.both.groups,48);
  assert.equal(bySignal.stockout.causeOnly.exact,48);
  assert.equal(bySignal.stockout.cited.exact,96);
  assert.ok(bySignal.price.screened.extra>0&&bySignal.promotion.screened.extra>0);
});
