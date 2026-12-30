import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseUniqueJson} from '../src/runtime/input-format.ts';

test('equal names after decoding count only within one object, independent of escapes and indentation',()=>{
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
