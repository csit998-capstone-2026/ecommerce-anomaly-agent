import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {summarizeTrials} from '../eval/repair-study.ts';
import {sourceSnapshot} from '../eval/source-snapshot.ts';

type Repair={schema:string;rows:Parameters<typeof summarizeTrials>[0];rowsDigest:string;
  summary:ReturnType<typeof summarizeTrials>};
const digest=(v:unknown)=>hash('sha256',JSON.stringify(v));
const counter=()=>({changed:0,removed:0,work:0});
export function compareRepair(before:Repair,after:Repair){
  const result={local:counter(),single:counter()};
  for(const study of [before,after]){
    assert.equal(study.schema,'snapshot-repair-1');
    assert.equal(study.rows.length,306);
    assert.equal(study.rowsDigest,digest(study.rows));
    assert.deepEqual(study.summary,summarizeTrials(study.rows));
  }
  for(const [i,{results:was,...info}] of before.rows.entries()){
    const {results:now,...current}=after.rows[i]!;
    assert.deepEqual(info,current);
    assert.deepEqual(Object.keys(now),Object.keys(was));
    assert.deepEqual(now.late,was.late);
    assert.deepEqual(now.restart,was.restart);
    for(const key of ['local','single'] as const){
      const a=was[key],b=now[key];
      if(isDeepStrictEqual(a,b))continue;
      assert.equal(b.state,'isolated');
      if(key==='local')assert.equal(info.fault,'approval');
      assert.ok(b.calls<a.calls&&b.work<a.work);
      assert.deepEqual(a.ledger.slice(0,b.calls),b.ledger);
      assert.deepEqual({...a,calls:b.calls,work:b.work,ledger:b.ledger},b);
      const change=result[key];
      change.changed++;change.removed+=a.calls-b.calls;change.work+=a.work-b.work;
    }
  }
  return result;
}
const archive='archive/review-r372/';
const read=(name:string)=>readFile(new URL('../eval/'+name,import.meta.url));
type Pins={pairs:Record<string,[string,string]>;ordinary:Record<string,string>};
// Only provenance fields may differ in these repeated measurements.
const omit:Record<string,string[]>={
  'market-manifest':['source.runtime'],'market-development':['freeze'],'market-confirmation':['freeze'],
  'market-http':['runtime'],'sales-mix':['source'],'invariance-study':['sourceVersion.source'],
  'focused-study':['source'],'paired-routing-study':['source.source'],'packet-study':['source.source'],
  'onset-study':['source.source'],'onset-sweep':['source'],'concurrency-study':['source.digest'],
};
export async function reviewHistory(fetch=read){
  const root=await fetch(archive+'pins.json');
  assert.equal(hash('sha256',root),'18045d329b643b4f2eb5e006581b23116f6579b2a882fa2df3e97465a5e8671d');
  const {pairs,ordinary}:Pins=JSON.parse(root.toString());
  let repair:ReturnType<typeof compareRepair>|undefined;
  for(const [name,expected] of Object.entries(pairs)){
    const a=await fetch(archive+name+'.json'),b=await fetch('results/'+name+'.json');
    assert.deepEqual([hash('sha256',a),hash('sha256',b)],expected,name);
    const previous=JSON.parse(a.toString()),current=JSON.parse(b.toString());
    if(name==='repair-study')repair=compareRepair(previous,current);
    else if(name==='onset-sweep-time'){
      assert.equal(previous.unit,current.unit);
      assert.notEqual(previous.data,current.data);
      for(const [k,group] of Object.entries<any>(previous.results)){
        const y=current.results[k];
        assert.equal(group.inputs,y.inputs);
        assert.deepEqual(group.pairs.map((p:any)=>p.orderedFirst),y.pairs.map((p:any)=>p.orderedFirst));
        assert.notDeepEqual(group.pairs,y.pairs);
      }
    }else{
      assert.ok(omit[name]);
      for(const key of omit[name])for(const obj of [previous,current]){
        const path=key.split('.');
        const last=path.pop()!;
        const parent=path.reduce((value,k)=>value[k],obj);
        assert.ok(Object.hasOwn(parent,last));
        delete parent[last];
      }
      assert.deepEqual(current,previous,name);
    }
  }
  assert.ok(repair);
  const runtime=(await sourceSnapshot()).sourceSha256;
  for(const [name,expected] of Object.entries(ordinary)){
    const result=JSON.parse((await fetch('results/'+name+'.json')).toString());
    if(name==='latest')delete result.generatedAt;
    const stamp=result.environment??result.source??result.provenance;
    assert.equal(stamp.sourceSha256,runtime,name);
    delete stamp.sourceSha256;
    assert.equal(digest(result),expected,name);
  }
  return {pairs:Object.keys(pairs).length,ordinary:Object.keys(ordinary).length,repair};
}
if(import.meta.main){
  assert.deepEqual(process.argv.slice(2),['--check']);
  console.log('Previous measurements checked',await reviewHistory());
}
