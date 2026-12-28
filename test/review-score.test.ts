import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {makeStudy,type Label} from '../scripts/reviews/protocol.ts';
import {scoreStudy,paired,top,decide,strictResult,predict} from '../scripts/reviews/score.ts';

const load=(k:string)=>JSON.parse(readFileSync('data/rehearsal/'+k+'.json','utf8'));
const single={choice:'single',causes:['conversion_decline']} as Omit<Label,'id'>;

test('R310: zero, negative and unsupported rows cannot fill up a top-two list',()=>{
  const r=(cause:string,score:number,ok=true)=>({cause,score,supportEvidenceIds:ok?['e']:[]});
  assert.deepEqual(top([r('stockout',.88),r('traffic_decline',0),r('conversion_decline',-1),r('price_or_promotion_change',.6,false)] as any),['stockout']);
});

test('R311: abstention, bad sales data, joint change, unsupported confidence and false normal are distinct',()=>{
  const ref={...single,id:'c001'};
  assert.deepEqual(strictResult(single,ref),{correct:1,unsafe:0,falseNormal:0});
  for(const choice of ['incomparable','normal','uncertain'] as const){
    assert.equal(strictResult(single,{choice,causes:[],id:'c001'}).unsafe,1);
    assert.equal(strictResult({choice,causes:[]},ref).falseNormal,Number(choice==='normal'));
  }
  assert.equal(strictResult({choice:'uncertain',causes:[]},{choice:'incomparable',causes:[],id:'c001'}).correct,0);
  const mixed={choice:'joint' as const,causes:['traffic_decline','conversion_decline'] as Label['causes'],id:'c001'};
  assert.equal(strictResult({...mixed,causes:mixed.causes.toReversed()},mixed).correct,1);
  assert.equal(strictResult(single,mixed).correct,0);
  const summary={salesSummary:{gap:null,changeRatio:-.5},verification:{status:'insufficient',timing:{outcome:'joint'}}};
  assert.deepEqual(decide(summary as any),{choice:'joint',causes:['conversion_decline','traffic_decline']});
});

test('R312: average within SKU before paired resampling; zero and one usable groups do not produce intervals',()=>{
  const report=paired([{group:'1',baseline:0,current:1},{group:'1',baseline:0,current:1},{group:'2',baseline:1,current:0}],1);
  assert.equal(report.denominator,3);
  assert.equal(report.baseline,1);
  assert.equal(report.current,2);
  assert.equal(report.groupCount,2);
  assert.equal(report.equalGroupDelta,0);
  assert.deepEqual(report.paired95,[-1,1]);
  assert.deepEqual(paired([],1),{denominator:0,baseline:0,current:0,groupCount:0,equalGroupDelta:null,paired95:null});
  const one=paired([{group:'1',baseline:1,current:2},{group:'1',baseline:2,current:2}],2);
  assert.equal(one.equalGroupDelta,.25);
  assert.equal(one.paired95,null);
});

test('R309–314: the neutral input boundary sees no labels; independent scoring uses a matched budget, labels never change predictions',async()=>{
  const study=makeStudy(['gap','steady','joint','timing'].map(load),'a'.repeat(64),'practice');
  const labels:Label[]=[{id:'c001',choice:'uncertain',causes:[]},{id:'c002',choice:'normal',causes:[]},
    {id:'c003',choice:'joint',causes:['conversion_decline','traffic_decline']},{id:'c004',...single}];
  const seen:string[]=[];
  const first=await scoreStudy(study,labels,async(d,...extra:any[])=>{
    seen.push(d.diagnosisCase.caseId);assert.deepEqual(extra,[]);
    assert.deepEqual(Object.keys(d).sort(),['diagnosisCase','observations','synthetic']);
    return predict(d);
  });
  assert.equal(seen.length,4);
  assert.equal(first.m4.singleTop1.denominator,1);
  assert.equal(first.m4.doubleTop2.denominator,2);
  assert.equal(first.m5.correct.denominator,4);
  assert.equal(first.m5.correct.current,4);
  assert.equal(first.independenceVerified,false);
  assert.equal(first.coverage.meetsCaseQuota,false);
  assert.equal(first.maxQueries,6);
  for(const row of first.cases){
    for(const plan of [row.prediction.fixed,row.prediction.adaptive]){
      assert.ok(plan.reads.length<=6);
      assert.deepEqual(plan.reads.slice(0,2),['units_sold','visitors']);
    }
  }
  const changed=labels.toReversed().map(l=>({...l,choice:'normal' as const,causes:[]}));
  const second=await scoreStudy(study,changed);
  assert.notEqual(second.m5.correct.current,4);
  assert.deepEqual(second.cases.map(v=>v.prediction),first.cases.map(v=>v.prediction));
  await assert.rejects(scoreStudy(study,labels.slice(1)));
  await assert.rejects(scoreStudy(study,[labels[0]!,...labels.slice(0,-1)]));
  await assert.rejects(scoreStudy(study,[{...labels[0]!,choice:'single',causes:[]},...labels.slice(1)]));
});
