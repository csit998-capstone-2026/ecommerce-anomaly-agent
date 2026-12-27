import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {materials,workerSource} from '../scripts/standalone-site.ts';
import {inspectInput} from '../scripts/standalone/engine.js';
import {checkedLesson} from '../scripts/local-update/lesson.ts';
import {packExample} from '../scripts/standalone/samples.ts';
import {readExample} from '../scripts/standalone/example.js';

test('D09 four verified inputs retain every key order, missing value, zero and decimal exactly',async()=>{
  const {samples}=await materials();
  const {input}=await inspectInput(await readFile('data/rehearsal/gap.json','utf8'));
  const expected=[samples['02']!,samples['04']!,JSON.stringify(input),JSON.stringify((await checkedLesson()).input)];
  const html=await readFile('offline/diagnose.html','utf8');
  const text=html.split('<script>')[1]!.split('</script>')[0]!.trimEnd();
  const marker='\nlaunchLocal(',start=text.lastIndexOf(marker);
  assert.ok(start>0&&text.endsWith(');'));
  const [options,worker]=JSON.parse('['+text.slice(start+marker.length,-2)+']');
  assert.equal(worker,await workerSource());
  const {review:r,samples:s}=options,inputs=[s['02'],s['04'],r.gap,r.stock.input];
  let total=0;
  for(const [i,raw] of expected.entries()){
    const packet=packExample(raw);
    assert.deepEqual(inputs[i],packet);
    assert.equal(readExample(JSON.parse(JSON.stringify(packet))),raw);
    total+=Buffer.byteLength(JSON.stringify(packet));
  }
  assert.ok(total<63000,String(total));
});
test('D09 only exact synthetic examples are packable and invalid dictionary references fail before input',()=>{
  const sample={synthetic:true,observations:[{metric:'price',value:0},{value:0.02,metric:'price'},
    {value:null,metric:'price',error:'无有效值'}]};
  const raw=JSON.stringify(sample);
  assert.equal(readExample(packExample(raw)),raw);
  for(const s of [JSON.stringify({...sample,synthetic:false}),'{}',' '+raw,raw+'\n',
    raw.replace('"value":0.02','"value":0.020'),raw.replace('"value":0','"value":1,"value":0')]){
    assert.throws(()=>packExample(s));
  }
  const packet=packExample(raw);
  for(const change of [{rows:[[0,-1]]},{rows:[[0,0,9999]]},{rows:[[0,'1',1]]},
    {rows:[[12,0,1]]},{keys:[['a','a']]},{header:{synthetic:false,observations:null}}]){
    assert.throws(()=>readExample({...packet,...change}));
  }
});
