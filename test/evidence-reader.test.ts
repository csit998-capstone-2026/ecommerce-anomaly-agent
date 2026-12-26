import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evidenceIndex,matchRows} from '../web/evidence-reader.js';

const bounds={baselineWindow:{start:'2026-01-01',end:'2026-01-02'},anomalyWindow:{start:'2026-01-03',end:'2026-01-04'}};
const raw={caseId:'ours',metric:'stock_on_hand',status:'ok',unit:'件',source:'店内<1>',value:0,observedDate:'2026-01-03',sourceUpdatedAt:'2026-01-03T00:00:00Z'};
const item={caseId:'ours',observationIds:['o2','o1','o3','o4','o5','o6']};
const rows=[
  {...raw,observationId:'o1',observedDate:'2026-01-01',metric:'units_sold',value:28},
  {...raw,observationId:'o2'},
  {...raw,observationId:'o3',source:'旧表',sourceUpdatedAt:'2026-01-03T07:59:59+08:00',value:1},
  {...raw,observationId:'o4',status:'missing',value:null},
  {...raw,observationId:'o5',status:'error',value:null},
  {...raw,observationId:'o6',observedDate:'2026-01-04',sourceUpdatedAt:null},
  {...raw,observationId:'o7',observedDate:'2026-01-04',value:819},
  {...raw,observationId:'o8',observedDate:'2026-01-02'},
];
const series=[{date:'2026-01-04',metricStates:{stock_on_hand:'conflict'}}];
test('R187/189: index only cited rows, preserve a real zero and mark status even if the other source was not cited',()=>{
  const view=evidenceIndex(rows.toReversed(),bounds,series)(item);
  assert.deepEqual(view.rows.map(x=>x.id),item.observationIds);
  assert.deepEqual(view.dates,['2026-01-01','2026-01-03','2026-01-04']);
  assert.deepEqual(view.metrics.toSorted(),['stock_on_hand','units_sold']);
  assert.equal(view.rows[0].row.value,0);
  assert.deepEqual(view.rows.map(x=>x.status),['ok','ok','stale','missing','error','conflict']);
  assert.doesNotMatch(JSON.stringify(view),/819/);
});
test('R187: unresolved, foreign, duplicate and missing IDs never display raw values',()=>{
  const view=evidenceIndex([...rows,{...rows[0],value:550},{...raw,caseId:'other',observationId:'x',value:111}],bounds,series)(
    {caseId:'ours',observationIds:['x','o1','bad']});
  assert.ok(view.rows.every(x=>!x.row&&x.status==='unresolved'));
  assert.equal(matchRows(view,{review:true}).length,3);
  assert.deepEqual(view.metrics,[]);
  assert.deepEqual(view.dates,[]);
  assert.doesNotMatch(JSON.stringify(view),/550|111|店内/);
});
test('R188: scope, period, date, metric and review filters intersect, never mutate the evidence',()=>{
  const view=evidenceIndex(rows,bounds,series)(item);
  const ids=filter=>matchRows(view,filter).map(x=>x.id);
  assert.deepEqual(ids({period:'baseline'}),['o1']);
  assert.deepEqual(ids({period:'anomaly',metric:'units_sold'}),[]);
  assert.deepEqual(ids({period:'anomaly',metric:'stock_on_hand',date:'2026-01-03',review:true}),['o3','o4','o5']);
  assert.deepEqual(ids({date:'2026-01-02'}),[]);
  assert.deepEqual(ids({}),item.observationIds);
});
