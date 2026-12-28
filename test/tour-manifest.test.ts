import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {assertVisible,readTour,renderWalkthrough,frameHashes,checkFrames} from '../scripts/walkthrough-view.ts';
const tiny='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+rX3gAAAAASUVORK5CYII=';
const data=[{section:'诊断',title:'测试',text:'</script><a href="https://example.org">未激活</a>',image:tiny}];

test('R280: a missing fact blocks capture, including digits that changed',()=>{
  assert.doesNotThrow(()=>assertVisible('负向对照','耗时增加 0.48%',['增加',/0\.48%/]));
  assert.throws(()=>assertVisible('负向对照','耗时增加 0.49%',['增加',/0\.48%/]),/负向对照/);
});
test('R283: only known serialized frame fields, content and an unchanged renderer round trip',()=>{
  const plain=renderWalkthrough(data);
  assert.deepEqual(readTour(plain),data);
  assert.ok(!plain.includes(data[0]!.text));
  assert.throws(()=>readTour(plain+' '));
  assert.throws(()=>renderWalkthrough([...data,{...data[0]!,image:'https://example.org/a.png'}]));
  assert.throws(()=>renderWalkthrough([{...data[0]!,secret:'untracked'}]));
  assert.throws(()=>renderWalkthrough([]));
  assert.notDeepEqual(frameHashes(data),frameHashes([{...data[0]!,title:'另一个'}]));
});
test('R284: the delivered tour has separate verified operator and study sections and rejects damage',async()=>{
  const file=await readFile('offline/diagnosis-current.html','utf8');
  const frames=readTour(file);
  assert.equal(frames.length,25);
  assert.deepEqual([...new Set(frames.map(f=>f.section))],['经营诊断','补查复核','算法单例','配对实验']);
  const summary=frames.map(f=>f.title+' '+f.text).join(' ');
  for(const item of ['未促销','415','复用','UCI','0.48%','88.40%','947','交叉'])assert.ok(summary.includes(item),item);
  assert.doesNotMatch(summary,/差距超过 15|白名单上线|真实店铺准确率/);
  assert.ok(!file.includes('/private/tmp/')&&!file.includes('/Volumes/')&&!file.includes('Idempotency-Key'));
  await checkFrames(file);
  await assert.rejects(checkFrames(file.replace('415 元','514 元')));
  await assert.rejects(checkFrames(file.replace('data:image/png;base64,iVB','data:image/png;base64,iVC')));
  await assert.rejects(checkFrames(file,async name=>Buffer.concat([await readFile(name),Buffer.from(' ')])));
});
