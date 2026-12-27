import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {validateBusinessDataset} from '../src/data/json-tools.ts';
import {config,scenarioNames,reference,products,examples} from '../scripts/direction/generate.ts';

const state={before:100,after:60,unverified:false,impacts:[20,7,0,0,0]};
test('D20: actions use exact loss thresholds, a runner-up of one fifth matters even with a large main effect',()=>{
  assert.equal(reference(state),'traffic_decline');
  assert.equal(reference({...state,before:0}),'defer');
  assert.equal(reference({...state,after:91}),'normal');
  assert.equal(reference({...state,after:90}),'defer');
  assert.equal(reference({...state,after:90,impacts:[0,5,0,0,0]}),'conversion_decline');
  assert.equal(reference({...state,unverified:true}),'defer');
  for(const [i,v] of ['traffic_decline','conversion_decline','stockout','price_or_promotion_change','defer'].entries()){
    assert.equal(reference({...state,impacts:Array.from({length:5},(_,j)=>i===j?20:0)}),v);
  }
  for(const impacts of [[20,8,0,0,0],[20,0,0,0,9],[20,0,19,0,0]]){
    assert.equal(reference({...state,impacts}),'defer');
    assert.equal(reference({...state,impacts},true),'traffic_decline');
  }
  assert.equal(reference({...state,impacts:[20,20,0,0,0]},true),'defer');
});
test('D17–D20: seeded inputs are separate from verdicts and other products, and shared shocks have observable pairs',async()=>{
  assert.deepEqual(Object.values(config).map(c=>c.products),[36,180]);
  assert.equal(scenarioNames.length,18);
  assert.doesNotMatch(await readFile('scripts/direction/generate.ts','utf8'),/algorithms|ranking|verifyConclusion|diagnoseWithTools|direction\/signal/);
  const ids=new Set<string>();
  for(const label of ['development','confirmation'] as const){
    const strata=Array<number>(12).fill(0);
    const beginnings=new Set<number>();
    for(const pack of products(label)){
      const {product,stratum}=pack[0]!.answer;
      strata[stratum]!++;
      assert.deepEqual(pack.map(x=>x.answer.scenario),scenarioNames);
      assert.equal(new Set(pack.map(x=>x.input.diagnosisCase.skuId)).size,1);
      assert.equal(new Set(pack.map(x=>JSON.stringify(x.costs))).size,1);
      const regular=pack[0]!.answer.after;
      beginnings.add(new Date(pack[0]!.input.diagnosisCase.baselineWindow.start).getUTCDay());
      if(product===3)assert.deepEqual(examples(label,product),pack);
      for(const {input,answer} of pack){
        const {caseId,anomalyWindow}=input.diagnosisCase;
        assert.ok(!ids.has(caseId));ids.add(caseId);
        assert.equal(input.observations.length,168);
        assert.equal(answer.ordinary,regular);
        assert.equal(reference(answer),answer.primary);
        assert.ok(answer.impacts.every(n=>Number.isSafeInteger(n)&&n>=0&&answer.after+n<=regular));
        assert.ok(answer.after<=regular);
        if(product<12)validateBusinessDataset(input);
        if(!product)assert.doesNotMatch(JSON.stringify(input),/"(primary|impacts|unverified|onset|scenario|stratum|costs|answer|target)"/);
        for(let i=0;i<28;i++){
          const [u,v,o,s]=input.observations.slice(i*6,i*6+4).map(x=>x.value);
          assert.ok(v!>=0&&u!>=0);
          if(o!==null)assert.ok(o!<=u!&&o!<=v!&&(u===0)===(o===0));
          if(!s)assert.equal(u,0);
          if(o===null)assert.ok(answer.scenario==='hiddenOrders'&&i>=14+answer.onset);
          if(s===null)assert.ok(answer.scenario==='hiddenStock'&&i>=24);
        }
        const sales=input.observations.filter(e=>e.metric==='units_sold');
        assert.equal(sales.filter(e=>e.observedDate>=anomalyWindow.start).reduce((n,e)=>n+e.value!,0),answer.after);
      }
      assert.deepEqual(pack[1]!.answer.impacts,[regular-pack[1]!.answer.after,0,0,0,0]);
      assert.equal(pack[3]!.answer.impacts[0],pack[2]!.answer.after-pack[3]!.answer.after);
      assert.equal(pack[3]!.answer.impacts[1],pack[1]!.answer.after-pack[3]!.answer.after);
      assert.equal(pack[9]!.answer.impacts[2],pack[1]!.answer.after-pack[9]!.answer.after);
      assert.equal(pack[15]!.answer.after,pack[3]!.answer.after);
      assert.equal(pack[16]!.answer.after,pack[8]!.answer.after);
      assert.equal(pack[17]!.answer.after,regular);
      assert.ok(pack[17]!.answer.before>pack[0]!.answer.before);
    }
    assert.deepEqual(strata,Array(12).fill(config[label].products/12));
    assert.equal(beginnings.size,7);
  }
  assert.equal(ids.size,3888);
  assert.throws(()=>examples('confirmation',180));
});
