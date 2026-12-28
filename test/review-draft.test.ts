import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createReviewDrafts} from '../web/supplements.js';
import {localInputToIso} from '../web/intake.js';

test('R75/R76: drafts have an exact run version and a strict twenty-item retention bound',()=>{
  const drafts=createReviewDrafts();
  const row=(n:number)=>({runId:'r-'+n,inputVersion:'v-'+n});
  for(let i=0;i<20;i++)drafts.save(row(i),{source:'note-'+i});
  const entry={source:'updated'};
  drafts.save(row(0),entry);
  entry.source='changed';
  drafts.save(row(20),{source:'next'});
  assert.equal(drafts.get(row(0))?.source,'updated');
  assert.equal(drafts.get(row(1)),undefined);
  assert.equal(drafts.get({...row(0),inputVersion:'other'}),undefined);
  drafts.forget({...row(0),inputVersion:'other'});
  assert.equal(drafts.get(row(0))?.source,'updated');
  drafts.forget(row(0));
  assert.equal(drafts.get(row(0)),undefined);
});
test('R78: no implicit timestamps, date rollover, malformed time or wrong zone silently accepted',()=>{
  for(const s of ['','2026-09-14','2026-02-30T23:05','2026-12-01T24:00','2026-02-01T23:12Z']){
    assert.throws(()=>localInputToIso(s,'日期'));
  }
  for(const s of ['2026-02-01T23:05','2026-02-01T23:05:12']){
    assert.equal(localInputToIso(s,'日期'),new Date(s).toISOString());
  }
});
