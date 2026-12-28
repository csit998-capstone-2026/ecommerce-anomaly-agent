import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {renderWalkthrough} from '../scripts/export-walkthrough.ts';

test('offline tour has no network dependency, supports keys, never labels screenshots as live',async t=>{
  const img='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:720}});
  const requests:string[]=[];
  page.on('request',r=>{if(!r.url().startsWith('data:'))requests.push(r.url());});
  await page.context().setOffline(true);
  await page.setContent(renderWalkthrough([
    {title:'图示 A',text:'第一张',image:img},{title:'图示 B',text:'<script>不要执行</script>',image:img},
  ]));
  assert.match(await page.innerText('body'),/离线.*截图/);
  assert.equal(await page.innerText('h1'),'图示 A');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.innerText('h1'),'图示 B');
  assert.ok((await page.innerText('#note')).includes('<script>'));
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.innerText('h1'),'图示 A');
  await page.selectOption('select','1');
  assert.equal(await page.innerText('h1'),'图示 B');
  assert.deepEqual(requests,[]);
});
