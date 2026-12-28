import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createSession} from '../scripts/standalone/session.js';
import {inspectInput,runDiagnosis} from '../scripts/standalone/engine.js';
import {reopen} from '../scripts/standalone/report.js';
import {inspectCosts} from '../scripts/compact-count/preview.js';
import {compileTable} from '../scripts/compact-count/table.ts';
import {counters} from '../scripts/compact-count/counter.js';
import {limits} from '../scripts/compact-count/panel.ts';
import {scopeFor,choice,measure} from '../scripts/compact-count/score.ts';
import {selectReportContext} from '../src/algorithms/report-budget.ts';
import {estimateTokensHeuristic} from '../src/algorithms/context-budget.ts';
import {localTokenizer} from '../src/experiments/replay.ts';

const table=await compileTable(),exact=await localTokenizer();
const tools={createSession,selectReportContext,counters,table};
const saved=JSON.parse(await readFile('examples/saved-round.json','utf8'));
const file=(r:any)=>new Blob([JSON.stringify(r)]);
async function command(r:any){
  const run=createSession();
  const view=await run.perform({type:'open',file:file(r)});
  run.close();
  return {runId:r.runId,inputVersion:r.inputVersion,ids:view.evidence.map((e:any)=>e.id),file:file(r)};
}
const input=await inspectInput(await readFile('data/mock-v1/files/examples/sample-02.json','utf8'));
const current=reopen(JSON.stringify(await runDiagnosis(input,input.inputVersion)));

test('L48–51: user preview reselects only visible IDs at every budget and never overclaims an upper bound',async()=>{
  for(const r of [current,...saved.data.rows.map((x:any)=>x.report)]){
    const message=await command(r);
    const out=await inspectCosts(tools,message);
    assert.equal(out.runId,r.runId);assert.equal(out.inputVersion,r.inputVersion);
    assert.deepEqual(out.ids,message.ids);
    const scope=scopeFor(r,'original');
    assert.deepEqual(out.rows.map((row:any)=>row.limit),limits);
    for(const [k,cost] of Object.entries({density:estimateTokensHeuristic,compact:counters(table).compact})){
      for(const row of out.rows){
        const selection=choice(scope,row.limit,cost);
        const grade=measure(scope,selection,row.limit,cost,exact);
        const cell=row[k];
        assert.deepEqual(cell.chosen,selection.items.map(({id,mode})=>({id,mode})));
        assert.equal(cell.charge,selection.estimatedTokens);
        assert.ok(cell.bound>=grade.actual);
        if(cell.precise)assert.equal(cell.bound,grade.actual);
        assert.equal(cell.over,cell.precise&&grade.actual>row.limit);
        assert.equal(cell.check,!cell.precise&&cell.bound>row.limit);
        if(k==='compact')assert.equal(cell.bound,cell.charge);
      }
    }
    assert.ok(!JSON.stringify(out).includes('Evidence IDs:'));
    assert.ok(!JSON.stringify(out).includes(r.observations[0].observationId));
    assert.ok(!JSON.stringify(out).includes(r.diagnosisCase.storeId));
  }
});
test('L49/L51: report and reference mismatches, unsupported text and malformed archives cannot manufacture a preview',async()=>{
  const c=await command(current);
  for(const a of [{...c,runId:'run-other'},{...c,ids:c.ids.toReversed()},{...c,ids:c.ids.slice(1)},
    {...c,file:file({...current,recommendation:'wrong'})},{...c,file:new Blob(['1'.repeat(16777217)])},
    {...c,inputVersion:'0'.repeat(64)},{...c,file:file(input.input)}])await assert.rejects(inspectCosts(tools,a));
});
