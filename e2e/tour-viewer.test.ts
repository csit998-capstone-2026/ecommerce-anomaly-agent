import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

test('R282: all measured frames can be viewed offline at phone width, with keyboard and reversible zoom',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1338,height:869},reducedMotion:'reduce'});
  page.setDefaultTimeout(4000);
  const failures:string[]=[];
  page.on('request',r=>{if(!r.url().startsWith('data:'))failures.push(r.url())});
  page.on('pageerror',e=>failures.push(e.message));
  await page.context().setOffline(true);
  await page.setContent(await readFile('offline/diagnosis-current.html','utf8'));
  assert.equal(await page.locator('#chapters button').count(),4);
  await page.locator('#chapters button').last().click();
  assert.match(await page.innerText('h1'),/M1/);
  await page.keyboard.press('ArrowRight');
  assert.match(await page.innerText('h1'),/M2/);
  const photo=page.locator('#picture');
  await photo.press('Enter');
  assert.ok(await page.locator('dialog').isVisible());
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('dialog').isHidden());
  assert.ok(await photo.evaluate(el=>document.activeElement===el));
  for(const width of [320,1280]){
    await page.setViewportSize({width,height:width===320?800:720});
    for(let i=0;i<25;i++){
      await page.selectOption('select',String(i));
      assert.equal(await page.innerText('#counter'),(i+1)+' / 25');
      const [w,h]=await photo.evaluate(async el=>{const img=el as HTMLImageElement;await img.decode();return [img.naturalWidth,img.naturalHeight]});
      assert.ok(w!>=580&&h!>100,i+' '+w+'x'+h);
      assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth+1),i+' '+width);
    }
    if(width===320)await page.getByRole('button',{name:'放大截图',exact:true}).click();
    else await photo.click();
    assert.ok(await page.getByRole('button',{name:'关闭大图'}).isVisible());
    await page.getByRole('button',{name:'关闭大图'}).click();
    assert.ok(await page.locator('dialog').isHidden());
  }
  assert.deepEqual(failures,[]);
});
