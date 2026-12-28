import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {diagnoseJsonFile} from '../src/cli.ts';
import {fileIssue,parseUniqueJson} from '../src/runtime/input-format.ts';

test('R149: equal names after decoding count only within one object, independent of escapes and indentation',()=>{
  const cases=[
    '{"date":1,"date":2}',String.raw`{"u\u006eits":25,"units":12}`,
    '{"inner":[{"":true, "":true}]}','{"other":null,"other":[]}',
    '{"__proto__":null,"__proto__":{"another":2}}','{"①":{},"①":{}}',
    String.raw`{"a\\b":1,"a\u005cb":2}`,String.raw`{"\ud83d\udd0e":1,"🔎":2}`,
  ];
  for(const text of cases)assert.throws(()=>parseUniqueJson(text),/重复/);
  for(const data of [[{x:'\\\"{}":2'},{x:'{}" : [true]'}],{x:1,a:[{x:2},[{x:3}]]},
    {n:'\\x',q:'\\\\[[]{}]',f:'汉字 \n \t'},[true,null,false,0,'',{}],
    {'':'','"':1,'//':2,'\\':3,'\\a':4,'\u007a':5,z:6,'🚛':7}, JSON.parse('{"__proto__":{"x":true}}')]){
    for(const spaces of [0,2])assert.deepEqual(parseUniqueJson(JSON.stringify(data,null,spaces)),data);
  }
  assert.throws(()=>parseUniqueJson('['.repeat(50)+'0'+']'.repeat(50)),/嵌套/);
  assert.throws(()=>parseUniqueJson('{"bad"}'));
  assert.deepEqual(parseUniqueJson('\ufeff{"name":"'+ '北京市'.repeat(30000)+'"}'),{name:'北京市'.repeat(30000)});
});
test('R148: nested extra fields are not returned in an issue, including unusual property names',async()=>{
  const good=JSON.parse(await readFile('data/rehearsal/weekday.json','utf8'));
  assert.equal(fileIssue(good),null);
  for(const [where,field] of [['diagnosisCase','diagnosisCase'],['anomalyWindow','anomalyWindow'],
    ['baselineWindow','baselineWindow'],['top','dataset'],['row','observations']]){
    const input=structuredClone(good);
    const o=where==='row'?input.observations[3]:where==='top'?input:where==='diagnosisCase'?input.diagnosisCase:input.diagnosisCase[where];
    o.unrelatedCustomerData='unrelatedCustomerData';
    const error=fileIssue(input);
    assert.equal(error?.field,field);
    assert.equal(error?.code,'extension');
    if(where==='row')assert.equal(error?.row,4);
    assert.doesNotMatch(JSON.stringify(error),/unrelated/);
  }
});
test('R147/149: CLI accepts a versioned raw file and rejects its own report and malformed text',async t=>{
  const root=await mkdtemp(join(tmpdir(),'input-cli-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const path=join(root,'sample.json');
  const original=await readFile('data/rehearsal/weekday.json','utf8');
  await writeFile(path,'\ufeff'+original);
  const report=await diagnoseJsonFile(path);
  await writeFile(path,JSON.stringify(report));
  await assert.rejects(diagnoseJsonFile(path),/诊断报告/);
  await writeFile(path,original.replace('"synthetic":','"synthetic":false,"synthetic":'));
  await assert.rejects(diagnoseJsonFile(path),/重复/);
  await writeFile(path,Buffer.concat([Buffer.from(original.slice(0,5)),Buffer.from([255]),Buffer.from(original.slice(5))]));
  await assert.rejects(diagnoseJsonFile(path),/UTF-8|utf-8/);
});
