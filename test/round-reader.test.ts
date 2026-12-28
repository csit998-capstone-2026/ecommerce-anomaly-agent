import test from 'node:test';
import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {renderReader,reviewExample} from '../scripts/round-reader.ts';

test('S47–S49 S53: standalone reader is the same implementation and only contains a pinned synthetic download',async()=>{
  const {doc,text}=await reviewExample();
  assert.equal(doc.selected,5);assert.equal(doc.synthetic,true);
  assert.equal(doc.total,372n);assert.equal(doc.rows.filter(r=>r.full).length,1);
  const html=await renderReader(text);
  assert.match(html,/connect-src 'none'/);assert.match(html,/default-src 'none'/);
  assert.doesNotMatch(html,/https?:\/\/|unsafe-inline|\bfetch\s*\(|\.innerHTML|\beval\s*\(|\blocalStorage\b|\bsessionStorage\b/);
  for(const tag of ['style','script']){
    const [_,body]=new RegExp('<'+tag+'[^>]*>([\\s\\S]*?)<\\/'+tag+'>').exec(html)!;
    assert.ok(html.includes("'sha256-"+hash('sha256',body!,'base64')+"'"));
  }
  for(const script of ['archive.js','reader.js','week.js']){
    const source=await readFile('scripts/rounds/'+script,'utf8');
    assert.ok(html.includes(source.trim()),script);
  }
  assert.ok(Buffer.byteLength(html)<350000);
  await assert.rejects(reviewExample(text.replace('栖木','别家')));
  const proof=await readFile('eval/results/rounds-preservation.json');
  assert.equal(hash('sha256',proof),'dbb0e703b2982e36de246f381e6c92e25e4c03653294e0f4d99fa03c32bb5f5e');
});

test('S72: publishing a batch requires the offline reader and all saved reports to validate',async()=>{
  const {scripts}=JSON.parse(await readFile('package.json','utf8'));
  assert.match(scripts['check:rounds'],/round-reader\.ts --check.*round-preservation\.ts --check/);
  assert.match(scripts['reproduce:rounds'],/round-preservation\.ts --reproduce/);
});
