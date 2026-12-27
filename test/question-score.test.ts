import assert from 'node:assert/strict';
import {test} from 'node:test';
import {versionOf} from '../src/runtime/requests.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {casesFor} from '../scripts/market/generate.ts';
import {prepareNote} from '../scripts/inquiry/compare.ts';
import {reviewScore,pool,interval,conclusion} from '../scripts/inquiry/score.ts';

const count=await localTokenizer();
async function trial(k=5,limit=32){
  const {input}=casesFor('confirmation',1)[k]!;
  const r=await diagnoseWithTools(input.diagnosisCase,createSnapshotReadTools(input,versionOf(input)),{
    synthetic:true,provenance:input.provenance,contextTokenCounter:count,
  });
  const answer=prepareNote(r,count)(0,limit);
  return {r,answer,row:reviewScore(r,answer,count)};
}

test('all cases count, source feasibility and actual topic presence are different outcomes',async()=>{
  const rows=await Promise.all([trial(),trial(0),trial(7),trial(3)]);
  const result=pool(rows.map(x=>x.row));
  assert.equal(result.n,4);assert.equal(result.screened,1);
  assert.equal(result.visible,2);assert.equal(result.feasible,1);
  assert.equal(result.cells.general.both,0);assert.equal(result.cells.kept.both,1);
  assert.equal(result.pairs.general.wins,1);
  assert.equal(result.pairs.general.losses,0);assert.equal(result.pairs.general.ties,3);
  assert.equal(result.cells.kept.lost,0);assert.equal(result.cells.kept.counterLost,0);
  assert.equal(rows[0]!.row.cells.kept.warnings,1);
  assert.equal(conclusion(result,result),'optional');
  assert.throws(()=>pool([]));
});

test('judge rejects inadmissible answer IDs, budgets, missing warnings, removed old counter and a false ceiling',async()=>{
  const {answer,r}=await trial();
  const bad=(modify:(x:typeof answer)=>void)=>{
    const data=structuredClone(answer);modify(data);
    assert.throws(()=>reviewScore(r,data,count));
  };
  bad(v=>v.visible.pop());bad(v=>v.cells.general.tokens--);
  bad(v=>v.cells.kept.refs.push(v.cells.kept.refs[0]!));
  bad(v=>v.cells.free.refs.push('foreign'));
  bad(v=>v.cells.filtered.answer='another case');
  bad(v=>v.cells.kept.missingOpposition=[]);
  bad(v=>v.extra=1);bad(v=>v.minimum=12);
  bad(v=>v.cells.kept.refs.shift());
  bad(v=>v.cells.kept.tokens=100);
  bad(v=>v.cells.cheap.ids.push('ev-stockout-1'));
});

test('bootstrap resamples whole products on a fixed grid and rejects missing exposure',()=>{
  assert.deepEqual(interval([2,2,2],5),{pp:40,lower:40,upper:40});
  const pair=interval([-2,2],2);
  assert.equal(pair.pp,0);assert.equal(pair.lower,-100);assert.equal(pair.upper,100);
  const a=interval([1,2,-2,2,1,-2],2);
  assert.deepEqual(a,interval([1,2,-2,2,1,-2],2));
  assert.throws(()=>interval([],13));assert.throws(()=>interval([14],13));assert.throws(()=>interval([1],0));
});
