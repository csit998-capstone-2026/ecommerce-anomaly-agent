import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {boardData,renderBoard} from '../scripts/defense-board.ts';

test('R236–243: every comparison is usable without a service, on mobile, with keyboard, CSV, and two fixed A4 pages',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'998 board '));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const path=join(folder,'实验复核.html');
  const board=await boardData();
  await writeFile(path,await renderBoard());
  const browser=await chromium.launch();t.after(()=>browser.close());
  const p=await browser.newPage({acceptDownloads:true,reducedMotion:'reduce'});
  await p.context().setOffline(true);
  const problems:string[]=[];
  p.on('pageerror',err=>problems.push(err.message));
  p.on('request',r=>{if(!r.url().startsWith('file:'))problems.push(r.url())});
  p.setDefaultTimeout(4300);
  await p.goto(pathToFileURL(path).href+'#m99/invalid');
  const tab=p.locator('[role=tab][aria-selected=true]');
  assert.equal(await tab.getAttribute('id'),'tab-m1');
  await p.press('#tab-m1','ArrowRight');await p.waitForSelector('#tab-m2[aria-selected=true]');
  await p.press('#tab-m2','End');await p.waitForSelector('#tab-m5[aria-selected=true]');
  await p.goBack();await p.waitForSelector('#tab-m2[aria-selected=true]');
  await p.goForward();await p.waitForSelector('#tab-m5[aria-selected=true]');
  for(const width of [1280,320]){
    await p.setViewportSize({width,height:820});
    for(const mod of board.modules){
      await p.click('#tab-'+mod.id);
      await p.waitForSelector('#tab-'+mod.id+'[aria-selected=true]');
      assert.equal(await p.locator('#condition option').count(),mod.views.length);
      for(const view of mod.views){
        await p.selectOption('#condition',view.id);
        await p.waitForSelector('#comparison[data-condition="'+view.id+'"]');
        assert.equal(await p.innerText('#question'),view.heading);
        assert.equal(await p.innerText('#takeaway'),view.takeaway);
        assert.equal(await p.innerText('#caveat'),view.caveat);
        assert.equal(await p.locator('#matrix tbody tr').count(),view.rows.length);
        assert.equal(await p.locator('#bars .track').count(),2);
        assert.equal(await p.locator('#scenarios tbody tr').count(),view.details?.length??0);
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),mod.id+view.id+width);
        assert.doesNotMatch(await p.innerText('body'),/undefined|NaN|\[object Object\]|Infinity/);
      }
    }
  }
  await p.click('#tab-m3');
  assert.equal(await p.isVisible('#scroll-note'),true);
  await p.selectOption('#condition','paired-merged');
  await p.waitForSelector('#comparison[data-condition="paired-merged"]');
  const download=p.waitForEvent('download');
  await p.click('#csv');
  const file=await download;
  assert.match(file.suggestedFilename(),/m3-paired-merged\.csv$/);
  const csv=await readFile(await file.path(),'utf8');
  for(const word of ['4559','4544','Zheng Sitian','误','SHA-256',board.sources['paired-routing-study']!])
    assert.ok(csv.includes(word),word);
  assert.doesNotMatch(csv,/4518|Yan Han|skuId|observationId/);
  await p.click('#sources summary');
  assert.ok((await p.innerText('#sources')).includes(board.sources['paired-routing-study']!));
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await p.emulateMedia({media:'print'});
  assert.equal(await p.locator('.sheet:visible').count(),2);
  const printed=await p.innerText('#printout');
  for(const mod of board.modules)assert.ok(printed.includes(mod.owner));
  assert.match(printed,/1[，,]?476/);
  assert.match(printed,/32 Token/);
  assert.match(printed,/最多补查 4 次/);
  assert.match(printed,/5 个模拟商品/);
  assert.match(printed,/operator-study-first/);
  assert.match(printed,/1,?248/);
  assert.match(printed,/114/);
  assert.match(printed,/market-confirmation/);
  assert.doesNotMatch(printed,/分组错位|paired-merged/);
  const bytes=await p.pdf({preferCSSPageSize:true,printBackground:true});
  assert.equal(bytes.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length,2);
  assert.deepEqual(problems,[]);
});
