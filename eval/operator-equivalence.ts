import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import type {operatorCode} from './operator-provenance.ts';

export const certification=new URL('results/operator-equivalence-v2.json',import.meta.url);
export const initialCode='81173071cd347774c0cdd744b5d100214002cc0dbec7fa2080281843a86d8d6d';
export const originals=[
  {file:'operator-study-first.json',split:'confirmation',count:960,
    archived:'738481ba31c211e8d96bb1819cb537cce50b3a64f44dc2b844e0a506154e7459',
    rows:'bb821bf6eec210d0229ac62bfed1434238b5defac550651d770ac9a04bba237b'},
  {file:'operator-regression.json',split:'regression',count:288,
    archived:'a4046f817c038f5cefa4ebd75cd83d31dd13d1dc03e426e375c96f4973376ce8',
    rows:'900ef20ec2ec930a89d202444ed0a120c21fc610ea54dab18a55b54b5920d653'},
] as const;
type Source=Awaited<ReturnType<typeof operatorCode>>;
type Initial=typeof originals[number];
type Equivalent={schema:'operator-equivalence-1';source:Source;previous:string;startedAt:string;finishedAt:string;
  node:string;runs:(Initial&{actual:string})[]};
export function verifyInitial(spec:Initial,bytes:Buffer){
  assert.equal(hash('sha256',bytes),spec.archived,'Archived evidence changed: '+spec.file);
  const data=JSON.parse(bytes.toString());
  assert.equal(data.source.digest,initialCode);
  assert.equal(data.split,spec.split);
  assert.equal(data.rows.length,spec.count);
  assert.equal(data.rowsHash,spec.rows);
  assert.equal(hash('sha256',JSON.stringify(data.rows)),spec.rows);
  return data;
}
// A successful replay only attests to these finite inputs and scoring columns.
export function verifyEquivalence(proof:Equivalent,current:Source){
  assert.equal(proof.schema,'operator-equivalence-1');
  assert.deepEqual(proof.source,current,'Repeat the paired experiments for this source revision');
  assert.equal(proof.previous,initialCode);
  assert.ok(Date.parse(proof.startedAt)<Date.parse(proof.finishedAt));
  assert.match(proof.node,/^v[0-9]+\.[0-9]+\.[0-9]+$/);
  assert.deepEqual(proof.runs,originals.map(spec=>({...spec,actual:spec.rows})));
}
export async function checkEquivalence(source:Source){
  const proof:Equivalent=JSON.parse(await readFile(certification,'utf8'));
  verifyEquivalence(proof,source);
  for(const spec of originals)verifyInitial(spec,await readFile(new URL(spec.file,certification)));
  return proof;
}
