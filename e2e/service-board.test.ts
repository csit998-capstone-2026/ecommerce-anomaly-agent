import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {reviewTrial} from '../scripts/long-run-review.ts';
import {renderService} from '../scripts/service-board.ts';

test('R326: service review remains honest about partial results, works by keyboard and offline at 320 px',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'offline service '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const bytes=await readFile('eval/archive/operator-interrupted.ndjson');
  const interrupted=await reviewTrial('interrupted',bytes);
  const one=await reviewTrial('interrupted',bytes.subarray(0,bytes.indexOf(10,bytes.indexOf(10)+1)+1));
  const file=join(dir,'service.html');
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:1240,height:780}});
  await p.context().setOffline(true);
  p.setDefaultTimeout(5000);
  const bad:string[]=[];
  p.on('request',r=>{if(!r.url().startsWith('file:'))bad.push(r.url())});
  p.on('pageerror',e=>bad.push(e.message));
  await writeFile(file,renderService([interrupted],{preview:true}));
  await p.goto(pathToFileURL(file).href);
  assert.match(await p.innerText('#state'),/预览.*373.*2,270/);
  assert.match(await p.innerText('#warning'),/270.*29,984/);
  assert.match(await p.innerText('#balance'),/1,509.*857.*459.*193/s);
  assert.match(await p.innerText('#coverage'),/59.*65/);
  assert.equal(await p.locator('#grid td').count(),65);
  assert.equal(await p.locator('#grid td.missing').count(),6);
  await p.locator('#measure input:checked').focus();
  await p.keyboard.press('ArrowRight');
  assert.ok(await p.locator('#measure input[value=elapsed]').isChecked());
  assert.match(await p.innerText('#measure-info'),/整轮/);
  await p.locator('summary').first().press('Enter');
  assert.match(await p.innerText('#accounting'),/11,962/);
  assert.match(await p.innerText('#accounting'),/2,238/);
  for(const width of [320,375,730,1100,1360]){
    await p.setViewportSize({width,height:810});
    for(const metric of ['rss','heap','ack','elapsed']){
      await p.locator('#measure input[value='+metric+']').check();
      assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth+1),width+'/'+metric);
      assert.match(await p.innerText('#measure-info'),['rss','heap'].includes(metric)?/MiB/:/ms/);
    }
    assert.ok(await p.evaluate(()=>document.querySelector('#state')!.getBoundingClientRect().top<90));
  }
  await writeFile(file,renderService([one],{preview:true}));
  await p.reload();
  assert.match(await p.innerText('#state'),/预览.*1.*2,270/);
  assert.match(await p.innerText('#drift'),/不足/);
  assert.match(await p.innerText('#distribution'),/未测/);
  assert.equal(await p.locator('#grid td.missing').count(),64);
  assert.doesNotMatch(await p.innerText('body'),/NaN|Infinity|undefined|已通过/);
  assert.deepEqual(bad,[]);
});
