import assert from 'node:assert/strict';
import {readExample} from './example.js';

type Scalar=string|number|boolean|null;
export function packExample(raw:string){
  const source=JSON.parse(raw);
  assert.equal(source.synthetic,true);
  assert.ok(Array.isArray(source.observations));
  const ids=new Map<Scalar,number>(),layouts=new Map<string,number>();
  const keys:string[][]=[],values:Scalar[]=[];
  const rows=source.observations.map((record:Record<string,Scalar>)=>{
    const fields=Object.keys(record);
    const name=JSON.stringify(fields);
    if(!layouts.has(name))layouts.set(name,keys.push(fields)-1);
    return [layouts.get(name)!,...fields.map(key=>{
      const v=record[key]!;
      assert.ok(v===null||['string','boolean','number'].includes(typeof v));
      if(!ids.has(v))ids.set(v,values.push(v)-1);
      return ids.get(v)!;
    })];
  });
  const packet={header:{...source,observations:null},keys,values,rows};
  assert.equal(readExample(packet),raw);
  return packet;
}
