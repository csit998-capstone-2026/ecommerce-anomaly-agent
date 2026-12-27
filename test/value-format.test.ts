import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {layouts,sequence,tape,render,asValue,type Value} from '../scripts/value-prompt/format.ts';
import {auditText,readSeries} from '../scripts/value-prompt/read.ts';

const input=JSON.parse(readFileSync('data/mock-v1/files/examples/sample-02.json','utf8'));
const report=await diagnoseWithTools(input.diagnosisCase,createSnapshotReadTools(input,versionOf(input)),
  {contextTokenCounter:await localTokenizer(),synthetic:true});
const points:Value[]=[
  [1,'price',1,'2024-02-28','valid',12.03],[2,'price',1,'2024-02-29','missing',null],
  [3,'price',1,'2024-03-01','error',null],[5,'price',1,'2024-03-03','stale',9.99],
  [6,'price',2,'2024-03-03','valid',0],[7,'price',2,'2024-03-05','undated',0],
  [8,'stock_on_hand',2,'2024-03-06','valid',0],[9,'stock_on_hand',2,'2024-03-07','valid',1]];
test('R595/R605: scope, source, date, day holes, leap day, error and measured zero survive inverse',()=>{
  const series=sequence(points);
  assert.equal(series.length,5);
  assert.deepEqual(readSeries(series,9),points);
  const row={...input.observations[0],sourceUpdatedAt:null,status:'ok',value:0};
  assert.deepEqual(asValue(row,12,3).slice(-2),['undated',0]);
  assert.deepEqual(asValue({...row,sourceUpdatedAt:'1999-01-01T00:00:00Z'},1,3).slice(-2),['stale',0]);
  assert.deepEqual(asValue({...row,value:null,status:'error'},1,3).slice(-2),['error',null]);
  assert.throws(()=>readSeries(series,8));
  for(const bad of [[1,'price',1,'2024-11-31',[10]],[1,'bad',1,'2024-11-11',[1]],
    [1,'price',1,'2024-11-11',[null]],[1,'price',1,'2024-11-11',[['missing',0]]],
    [1,'price',1,'2024-11-11',[]],[-1,'price',1,'2024-11-11',[1]]]){
    assert.throws(()=>readSeries([bad],10));
  }
});
test('R593/R595: only requested visible facts and their exact row union ever leave the report',()=>{
  const q=tape(report,1);
  assert.ok(q.facts.length>=3);
  const seen=new Set<number>();
  const chosen=q.facts.filter(f=>{if(seen.has(f.slot))return false;seen.add(f.slot);return true});
  const ids=chosen.map(f=>f.item.evidenceId);
  const before=JSON.stringify(report);
  for(const layout of layouts){
    const body=render(q,chosen,layout);
    const result=auditText(q,body);
    assert.deepEqual(result.ids,ids);
    assert.ok(result.points.length<chosen.reduce((n,v)=>n+v.numbers.length,0));
    assert.ok(result.points.some(v=>v[1]==='stock_on_hand'&&v[5]===0));
    for(const s of [input.diagnosisCase.storeId,input.diagnosisCase.skuId,input.diagnosisCase.caseId,
      ...report.observations.map(o=>o.observationId),...report.observations.map(o=>o.source)]){
      if(s.length>7)assert.equal(body.includes(s),false,s);
    }
    const other=tape(report,0);
    assert.throws(()=>auditText(other,body));
    assert.throws(()=>auditText(q,body+' '));
    assert.throws(()=>auditText(q,body.replace('{','{"task":1,')));
    for(const mutation of [(p:any)=>p.values.pop(),(p:any)=>p.facts[0].rows='1-88888888888',
      (p:any)=>p.facts[0].text='修改过',(p:any)=>p.facts.reverse(),(p:any)=>p.extra=1,(p:any)=>p.facts.push(p.facts[0])]){
      const obj=JSON.parse(body);mutation(obj);
      assert.throws(()=>auditText(q,JSON.stringify(obj)));
    }
  }
  assert.equal(JSON.stringify(report),before);
});
test('R593: no reopening hidden evidence, same position twice or a screened decision',()=>{
  const copy=structuredClone(report);
  const visible=copy.context.items.pop()!;
  copy.context.omittedIds.push(visible.id);
  assert.ok(!tape(copy,1).facts.some(x=>x.item.evidenceId===visible.id));
  const q=tape(report,1);
  assert.throws(()=>render(q,[q.facts[0]!,q.facts[0]!],'runs'));
  const bad=structuredClone(report);
  bad.observations[0]!.storeId='other-store';assert.throws(()=>tape(bad,1));
  const altered=structuredClone(report);altered.context.items[0]!.text+='extra';assert.throws(()=>tape(altered,1));
  (copy.verification as any).screening={outcome:'normal'};
  assert.equal(tape(copy,1).facts.length,0);
  assert.throws(()=>tape(report,6));
  assert.throws(()=>tape({...report,observations:Array(2049).fill(report.observations[0])},1));
});
