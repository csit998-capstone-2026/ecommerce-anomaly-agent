import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeFixture} from '../src/data/fixtures.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {createIntegrityTotals,checkSnapshotReads,BatchMismatch} from '../src/runtime/read-integrity.ts';
import type {Metric,Observation} from '../src/domain/contracts.ts';

const source=()=>{const {diagnosisCase,observations}=makeFixture('stockout',2);return {diagnosisCase,observations,synthetic:true}};
const version='safe-version';

test('R53: exact batch set, role and per-row equality are required, including all dates marked missing',async()=>{
  for(const corruption of ['missing','duplicate','empty','value','extra','identity','metric','wrong-set','metadata','shape']){
    const data=source();
    const tools=createSnapshotReadTools(data,version);
    const meter=createIntegrityTotals();
    const route=tools.routing!.routes[0].adapter;
    const read=route.queryMetric;
    route.queryMetric=async metric=>{
      const rows=await read(metric);
      const row=rows[0];
      if(corruption==='missing')rows.pop();
      if(corruption==='empty')return [];
      if(corruption==='duplicate')rows[1]=row;
      if(corruption==='value')row.value=456123;
      if(corruption==='extra')rows.push({...row,observationId:'private-new-id'});
      if(corruption==='identity')row.observationId='private-id';
      if(corruption==='metric')row.metric='visitors';
      if(corruption==='wrong-set')rows[0]={...row,source:'private-note',storeId:'other'};
      if(corruption==='metadata')row.fetchedAt='2060-05-05T00:00:00Z';
      if(corruption==='shape')return null as any;
      return rows;
    };
    const guarded=checkSnapshotReads(data,version,tools,meter);
    const [index,scan]=guarded.tools.routing!.routes;
    await assert.rejects(async()=>index.adapter.queryMetric('units_sold'),BatchMismatch,corruption);
    assert.equal(guarded.audit.unresolved,1,corruption);
    assert.equal(guarded.audit.verified,0);
    assert.equal(guarded.audit.rejected,1);
    await scan.adapter.queryMetric('visitors');
    assert.equal(guarded.audit.unresolved,1);
    const retry=await scan.adapter.queryMetric('units_sold');
    assert.deepEqual(retry,data.observations.filter(row=>row.metric==='units_sold'));
    assert.equal(guarded.audit.unresolved,0);
    assert.equal(guarded.audit.recovered,1);
    assert.equal(meter.recovered,1);
    assert.equal(meter.checked,3);
    assert.equal(meter.rejected,1);
    assert.equal(meter.verified,2);
    assert.equal(Object.values(meter.reasons).reduce((a,b)=>a+b,0),1);
    assert.doesNotMatch(JSON.stringify(meter),/456123|private|store|source|units_sold/);
  }
});
test('R53: a reversed batch has stable input order and detached results, absent metrics are genuine empty reads',async()=>{
  const data=source();
  data.observations=data.observations.filter(row=>row.metric==='units_sold');
  data.observations[0]={...data.observations[0],status:'missing',value:null,sourceUpdatedAt:null};
  const tools=createSnapshotReadTools(data,version);
  const original=structuredClone(data.observations);
  tools.queryMetric=metric=>metric==='visitors'?[]:data.observations.toReversed();
  const {audit,tools:guarded}=checkSnapshotReads(data,version,tools);
  const result=guarded.queryMetric('units_sold');
  assert.ok(Array.isArray(result));
  assert.deepEqual(result,original);
  result[1].value=12345;
  assert.deepEqual(data.observations,original);
  assert.deepEqual(await guarded.queryMetric('visitors'),[]);
  assert.equal(audit.verified,2);
  assert.equal(audit.empty,1);
  assert.equal(audit.reordered,1);
  assert.equal(audit.rejected,0);
});

test('R54: version changed since dispatch rejects the entire asynchronous batch, no hidden route is called',async()=>{
  const data=source();
  const tools=createSnapshotReadTools(data,version);
  const index=tools.routing!.routes[0];
  let current=version;
  index.version=()=>current;
  const read=index.adapter.queryMetric;
  index.adapter.queryMetric=async m=>{current='different';return read(m)};
  const checked=checkSnapshotReads(data,version,tools);
  await assert.rejects(async()=>checked.tools.routing!.routes[0].adapter.queryMetric('visitors'),BatchMismatch);
  assert.equal(checked.audit.rejected,1);
  assert.equal(checked.audit.reasons.version,1);
  assert.equal(checked.audit.unresolved,1);
});

test('R55-R56: failed or aborted physical reads are not counted as received batches, no provider text escapes',async()=>{
  const data=source();
  const tools=createSnapshotReadTools(data,version);
  tools.queryMetric=()=>{throw Error('private-merchant-secret')};
  const checked=checkSnapshotReads(data,version,tools);
  assert.throws(()=>checked.tools.queryMetric('visitors'),/^Error: 读取适配器未返回数据/);
  assert.equal(checked.audit.checked,0);
  const gate=Promise.withResolvers<Observation[]>();
  tools.queryMetric=(_m:Metric)=>gate.promise;
  const late=checkSnapshotReads(data,version,tools);
  const controller=new AbortController();
  const value=late.tools.queryMetric('visitors',controller.signal);
  controller.abort();
  gate.resolve([]);
  await assert.rejects(Promise.resolve(value),{name:'AbortError'});
  assert.equal(late.audit.checked,0);
  assert.equal(late.audit.unresolved,0);
});
