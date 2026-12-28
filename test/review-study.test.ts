import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {makeStudy,prepareForm,pairAnswers,resolveLabels,checkSheet,validateStudy,freeze} from '../scripts/reviews/protocol.ts';

const load=(n:string)=>JSON.parse(readFileSync('data/rehearsal/'+n+'.json','utf8'));
const one=load('gap'),two=load('steady');
const methods='3'.repeat(64);
const study=()=>makeStudy([one,two],methods,'practice');
const single={choice:'single',causes:['conversion_decline'],keys:['r001'],next:['visitors']};
const joint={choice:'joint',causes:['stockout','traffic_decline'],keys:['r002','r001'],next:[]};
const unknown={choice:'uncertain',causes:[],keys:[],next:[]};
function sheet(form:ReturnType<typeof prepareForm>,answers=[single,joint]){
  return {packet:form.packet,role:form.role,batch:form.batch,final:true,
    rows:form.cases.map((r:any)=>({id:r.id,...answers[Number(r.id.slice(1))-1]}))};
}

test('R301–304: neutral packages preserve classifications of dates and types, discard identities and bind the exact version',()=>{
  const a=structuredClone(one);
  a.observations[0].status='error';a.observations[0].value=null;a.observations[0].error='Private: error';
  a.observations[0].observationId='Private: key';a.observations[0].source='Private: source';
  a.provenance='Private: owner';
  const b=structuredClone(two);
  for(const r of [b.diagnosisCase,...b.observations]){r.storeId=a.diagnosisCase.storeId;r.skuId=a.diagnosisCase.skuId}
  const first=makeStudy([a,b],methods,'local'),second=makeStudy([a,b],methods,'local');
  assert.equal(first.cases[0].diagnosisCase.skuId,first.cases[1].diagnosisCase.skuId);
  assert.equal(first.cases[0].observations[0].value,null);
  assert.equal(first.cases[0].observations[0].status,'error');
  assert.notEqual(first.batch,second.batch);
  assert.ok(!JSON.stringify(first).includes('Private:'));
  for(const key of [a.diagnosisCase.storeId,a.diagnosisCase.caseId,a.diagnosisCase.skuId])
    assert.ok(!JSON.stringify(first).includes('"'+key+'"'));
  assert.deepEqual(validateStudy(first,methods),first);
  assert.throws(()=>validateStudy(first,'5'.repeat(64)));
  const mutated=structuredClone(first);
  mutated.cases[0].observations[0].status='missing';
  assert.throws(()=>validateStudy(mutated,methods));
  assert.equal(prepareForm(first,'A').cases[0].group,undefined);
  assert.notDeepEqual(prepareForm(first,'A').cases.map(c=>c.id),prepareForm(first,'B').cases.map(c=>c.id));
  assert.doesNotMatch(JSON.stringify(prepareForm(first,'A')),/skuId|storeId|provenance|label|rank|initialCause/);
  assert.equal(freeze({a:1,b:2}),freeze({b:2,a:1}));
});

test('R301: replicated business days, bad rows, embedded targets and oversize dates cannot silently become other cases',()=>{
  assert.throws(()=>makeStudy([],methods,'local'));
  const clone=structuredClone(one);
  for(const r of [clone.diagnosisCase,...clone.observations]){r.caseId='new';r.storeId='another'}
  for(const row of clone.observations){row.source='prefix-'+row.source;row.fetchedAt='2035-01-01T00:00:00Z';row.observationId+='-2'}
  clone.observations.reverse();
  assert.throws(()=>makeStudy([one,clone],methods,'local'),/重复/);
  for(const patch of [{goldCause:'stockout'},{observations:[{...one.observations[0],target:0}]},
    {diagnosisCase:{...one.diagnosisCase,baselineWindow:{start:'1970-01-01',end:'1972-01-01'}}},
    {provenance:'x'.repeat(1024*1024)}])assert.throws(()=>makeStudy([{...one,...patch}],methods,'local'));
  assert.throws(()=>makeStudy([{...one,synthetic:false}],methods,'practice'));
});

test('R306–308: every row must be complete, in scope, unique and from the expected independent packet',()=>{
  const scenario=study(),form=prepareForm(scenario,'A'),valid=sheet(form);
  const [a,b]=valid.rows;
  assert.equal(checkSheet(form,valid).length,2);
  for(const patch of [{packet:'x'},{role:'B'},{final:false},{batch:'x'},{rows:[a]},{rows:[a,a]},
    {rows:[a,{...b,choice:'maybe'}]},{rows:[a,{...b,id:'c103'}]},
    ...[{keys:[]},{causes:['unknown']},{causes:['stockout','stockout']},{label:1},{next:['secret']},{keys:['bad']}]
      .map(changes=>({rows:[{...a,...changes},b]}))]){
    assert.throws(()=>checkSheet(form,{...valid,...patch}));
  }
  assert.throws(()=>pairAnswers(scenario,valid,valid));
  assert.throws(()=>pairAnswers(scenario,sheet(prepareForm(study(),'A')),sheet(prepareForm(scenario,'B'))));
});

test('R307–308: equal sets can differ in order; do not count shared blanks as matched evidence',()=>{
  const s=study();
  const p=pairAnswers(s,sheet(prepareForm(s,'A'),[unknown,joint]),
    sheet(prepareForm(s,'B'),[unknown,{...joint,keys:['r001'],causes:[...joint.causes].reverse()}]));
  assert.deepEqual(p.disputes,[]);
  assert.equal(p.stats.agree,2);
  assert.equal(p.stats.kappa,1);
  assert.equal(p.stats.keys.empty,1);
  assert.equal(p.stats.keys.mean,.5);
  assert.equal(p.stats.next.mean,null);
  assert.equal(resolveLabels(s,p).length,2);
  assert.throws(()=>prepareForm(s,'C',p));
  assert.throws(()=>resolveLabels(s,p,{}));
  const q=pairAnswers(s,sheet(prepareForm(s,'A'),[single,single]),sheet(prepareForm(s,'B'),[single,single]));
  assert.equal(q.stats.kappa,null);
});

test('R308: a disagreement within the single-cause category is a disagreement; only the disputed item goes to C',()=>{
  const s=study(),other={...single,causes:['traffic_decline']};
  const p=pairAnswers(s,sheet(prepareForm(s,'A')),sheet(prepareForm(s,'B'),[other,joint]));
  assert.equal(p.stats.agree,1);
  assert.equal(p.stats.kappa,1/3);
  assert.deepEqual(p.disputes,['c001']);
  assert.throws(()=>resolveLabels(s,p));
  const c=prepareForm(s,'C',p);
  assert.equal(c.cases.length,1);
  assert.doesNotMatch(JSON.stringify(c),/conversion_decline|traffic_decline/);
  const resolved=resolveLabels(s,p,sheet(c,[unknown]));
  assert.deepEqual(resolved.map(r=>r.choice),['uncertain','joint']);
  assert.equal(p.stats.agree,1);
  const changed=structuredClone(p);changed.disputes=[];
  assert.throws(()=>resolveLabels(s,changed));
  const p2=pairAnswers(s,sheet(prepareForm(s,'A')),sheet(prepareForm(s,'B'),[unknown,joint]));
  assert.throws(()=>resolveLabels(s,p2,sheet(c,[unknown])));
});
