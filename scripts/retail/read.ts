import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {phases,value,type Phase} from './case.ts';

export const stores=['CA_1','CA_2','CA_3','CA_4','TX_1','TX_2','TX_3','WI_1','WI_2','WI_3'];
export const archive='cc704ba15d6802f8262e6ec7d4c6041e4ad6366a94365e8c84f721e450eed774';
type Series=[string,string,number[]];
export function checkSeries(r:unknown,phase:Phase):Series{
  assert.ok(Array.isArray(r)&&r.length===3&&stores.includes(r[0]));
  assert.ok(typeof r[1]==='string'&&/^(?:FOODS|HOBBIES|HOUSEHOLD)_\d_\d{3}$/.test(r[1]));
  assert.ok(Array.isArray(r[2])&&r[2].length===56*phases(phase).length&&r[2].every(value));
  return r as Series;
}

export async function* series(path:string,phase:Phase){
  phases(phase);
  const script=fileURLToPath(new URL('extract.py',import.meta.url));
  const child=spawn('python3',['-I',script,path,phase],{stdio:['ignore','pipe','ignore']});
  const done=once(child,'close').catch(()=>[-1]);
  const ids=new Map(stores.map(name=>[name,new Set<string>()]));
  const lines=createInterface({input:child.stdout!,crlfDelay:Infinity});
  try{
    for await(const text of lines){
      const tuple=checkSeries(JSON.parse(text),phase);
      const distinct=ids.get(tuple[0])!;
      assert.ok(!distinct.has(tuple[1]),'Duplicate store/item');distinct.add(tuple[1]);
      yield tuple;
    }
    assert.equal((await done)[0],0,'Failed to verify retail archive. Check Python 3 and the SHA-256 value.');
    const reference=ids.get(stores[0]!)!;
    for(const names of ids.values()){
      assert.equal(names.size,3049);assert.deepEqual(names,reference);
    }
  }finally{
    lines.close();
    if(child.exitCode===null&&!child.killed)child.kill();
    await done;
  }
}
