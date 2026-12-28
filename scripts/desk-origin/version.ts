import {readFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import assert from 'node:assert/strict';

export type Edition='current'|'original';
const digest='bc59d229d372c41f4c837a3e8c6cdf6c9d1218b876515561d6054d383cd96dd2';
const sha=(s:string|Buffer)=>hash('sha256',s);

// Only the changed paths are retained. Shared inputs always come from the
// tree under review, so any drift also invalidates the original identities.
export async function originals(bytes?:Buffer):Promise<Record<string,string>>{
  const file=bytes??await readFile('scripts/desk-origin/sources.json');
  assert.equal(sha(file),digest,'Recorded desk source bytes differ');
  const rows:Record<string,string[]>=JSON.parse(file.toString('utf8'));
  return Object.fromEntries(Object.entries(rows).map(([key,lines])=>{
    assert.match(key,/^scripts\/(?:followup\/(?:ui\/)?)?[a-z-]+\.(?:ts|js)$/);
    return [key,lines.join('\n')];
  }));
}
export async function editionFiles(paths:string[],edition:Edition):Promise<[string,string][]>{
  assert.ok(edition==='original'||edition==='current');
  const old=edition==='original'?await originals():null;
  return Promise.all(paths.map(async key=>[key,sha(old&&Object.hasOwn(old,key)?old[key]!:await readFile(key))] as [string,string]));
}
