import test from 'node:test';
import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {practiceRound} from '../scripts/rounds/practice.js';
import {confirmLedger} from '../scripts/round-http.ts';

const pins={
  'plan.json':'4847e5762f07517ff9e8293c1865d99f4e386c37761ee6d40d5e0c1274c4b32f',
  'development.ndjson':'543f38bff81eefba97398510ad0f3b98d37ca629d44828dc5a1ebbda1a7baef4',
  'development.json':'2c8f8e384d1e3be796372b6a22d6e28cd8bf1a9d29d52b4c2874185ae0ff2485',
  'confirmation.ndjson':'7d769fff03880600725e7edcb04079e9fefc3166ab25c1de762ec2aa3fb8577f',
  'confirmation.json':'ddbababfab113d4ce1be6b31b7eb6a16ae0a81ac0139c5529b3fbf6282e1ae89',
  'http.json':'59bd6d5d504410779f9efc0a7bb8ef391771b379bc032f279739cb31e7e68c44',
};

test('S43: the first six observations and the example delivered to the operator are the same files',async()=>{
  for(const [name,pin] of Object.entries(pins)){
    assert.equal(hash('sha256',await readFile('eval/results/rounds-'+name)),pin,name);
  }
  assert.equal(await readFile('examples/store-round.csv','utf8'),practiceRound().text);
  const raw=await readFile('eval/results/rounds-http.json','utf8');
  const report=JSON.parse(raw);
  confirmLedger(report,'mix');
  assert.equal(report.rows.length,240);
  const other=structuredClone(report);
  other.rows[0].versions[0]='f'.repeat(64);
  assert.throws(()=>confirmLedger(other,'mix'));
  other.rows[0]=report.rows[0];other.apiKey='extra';
  assert.throws(()=>confirmLedger(other,'mix'));
});
test('S43: quick checks read static records, while reproducing really connects to HTTP',async()=>{
  const {scripts:s}=JSON.parse(await readFile('package.json','utf8'));
  assert.equal(s['demo:rounds'],'node scripts/round-http.ts --demo');
  assert.match(s['check:rounds'],/round-study\.ts --check .*round-http\.ts --check/);
  assert.match(s['reproduce:rounds'],/round-study\.ts --check .*round-preservation\.ts --reproduce/);
});
