import test from 'node:test';
import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {editionFiles,originals} from '../scripts/desk-origin/version.ts';
import {identity} from '../scripts/desk-study.ts';
import {lock} from '../scripts/desk-contention.ts';
import {signature} from '../scripts/desk-midnight.ts';
import {copyLock} from '../scripts/copy-study.ts';
import {material,runs} from '../scripts/ledger-publication.ts';

const pinned=[
  "808de9d0ca3903fcc15a5a38094235d2855ab19b358d0ae0697b05e9ff30f081",
  "444dc6aae01b9e6fc6ab749ec114d93a17e33e96aec47b0d4628e270d659235a",
  "ebfec3bf1c5d9ac64c74444533962d3cfe0619abb84d876de2fe66645fc07131",
  "63b65f448664cc3356e70c76304cea0599ee9487ec80deed32f8677a97b6d54d"
];
test('F127: preserve all four original identities without using them for fresh measurements',async()=>{
  const old=[(await identity('original')).digest,await lock('original'),await signature('original'),await copyLock('original')];
  assert.deepEqual(old,pinned);
  const now=[(await identity()).digest,await lock(),await signature(),await copyLock()];
  assert.equal(new Set([...old,...now]).size,8);
  assert.deepEqual(await identity(),await identity('current'));
  const current=await identity();
  assert.equal(current.files['scripts/desk-origin/version.ts'],hash('sha256',await readFile('scripts/desk-origin/version.ts')));
  assert.equal(current.files['scripts/followup/ledger.ts'],hash('sha256',await readFile('scripts/followup/ledger.ts')));
  assert.ok(await material(await runs()));
});
test('F127: check source bytes, reject edits to the archive and never treat an unknown edition as checked',async()=>{
  const path='scripts/desk-origin/sources.json';
  const original=await readFile(path);
  const rows=await originals(original);
  const keys=['scripts/desk-study.ts','scripts/followup/ledger.ts','scripts/followup/server.ts','scripts/desk-midnight.ts'];
  for(const key of keys)assert.ok(rows[key].includes('export '));
  for(const v of [original.subarray(1),Buffer.concat([original,Buffer.from('\n')]),Buffer.from('{"../a":[] }')])
    await assert.rejects(originals(v));
  const old=await editionFiles(keys,'original'),now=await editionFiles(keys,'current');
  for(const [key,sha] of old)assert.equal(sha,hash('sha256',rows[key]));
  assert.deepEqual(now.map(([k])=>k),keys);
  assert.notEqual(now[0]![1],old[0]![1]);
  await assert.rejects(editionFiles(keys,'preview' as any));
  const common='scripts/followup/model.ts';
  assert.deepEqual(await editionFiles([common],'original'),await editionFiles([common],'current'));
});
