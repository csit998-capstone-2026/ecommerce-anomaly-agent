import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as csv from '../web/daily-csv.js';
import {scanStore,compareRound} from '../scripts/rounds/screen.js';
import {practiceRound} from '../scripts/rounds/practice.js';
import {checkSources} from '../scripts/rounds/intake.js';
import * as intake from '../web/intake.js';

test('S24–26: order spike, ongoing decline and late loss exercise, same data as the CSV handout',async()=>{
  const source=practiceRound();
  assert.equal(source.text,await readFile('examples/store-round.csv','utf8'));
  const s=scanStore(source.text,csv);
  assert.equal(s.total,8);assert.equal(s.comparable,7);assert.equal(s.excluded.gaps,1);assert.equal(s.candidates.length,6);
  assert.ok(!s.missing.length);
  assert.deepEqual(s.candidates.map(v=>v.delta),[140,120,98,70,56,28]);
  const alt=[...s.candidates].sort(compareRound);
  assert.deepEqual(alt.map(r=>r.delta).slice(0,3),[98,140,56]);
  assert.equal(alt.at(-1).minimum,0);assert.equal(alt.at(-1).support,6);
  assert.equal(alt[0].minimum,84);
  const sourceData=checkSources(s,source.source,intake);
  assert.equal(sourceData.synthetic,true);
  assert.equal(sourceData.sourceUpdatedAt,'2026-02-16T00:00:00.000Z');
  assert.equal(sourceData.fetchedAt,'2026-02-16T01:00:00.000Z');
  const scope=s.candidates.at(-1);
  assert.equal(csv.previewDailyCsv(source.text,scope).emptyCells,1);
  source.source.declared='false';
  assert.equal(practiceRound().source.declared,'true');
});
