import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Locator} from 'playwright-core';
import {start} from './operator-service.ts';

async function work(t:TestContext,width:number){
  const {base,call}=await start(t);
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width,height:788},reducedMotion:'reduce'});
  p.setDefaultTimeout(5500);
  await p.goto(base+'/#assistant');await p.click('#assistant-demo');
  await p.waitForSelector('#assistant-compare');
  async function compare(){
    const n=await p.locator('.assistant-references').count();
    await p.click('#assistant-compare');
    await p.locator('.assistant-references').nth(n).waitFor();
  }
  async function focused(item:Locator){
    await p.waitForFunction(el=>document.activeElement===el,await item.elementHandle());
    await p.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.ok(await item.evaluate(el=>{
      const link=el.getBoundingClientRect(),log=document.getElementById('assistant-messages')!.getBoundingClientRect();
      return link.top>=log.top-1&&link.bottom<=log.bottom+1&&link.bottom<=innerHeight&&
        document.documentElement.scrollWidth<=innerWidth;
    }));
  }
  const data=async()=>{
    const {counts,adapters}= (await call('/api/operations')).data;
    return [counts.accepted,counts.reads,adapters.calls];
  };
  return {p,base,compare,focused,data};
}

for(const width of [332,1260])test('R430–432: keyboard returns to the exact repeated citation '+width,async t=>{
  const {p,compare,focused,data}=await work(t,width);
  const draft='明天开会先核对哪项数据';
  await p.fill('#assistant-input',draft);
  const before=await data();assert.ok(before[2]>0);
  await compare();await compare();
  const response=p.locator('.assistant-message').filter({has:p.locator('.assistant-references')});
  assert.equal(await response.count(),2);
  const transcript=await p.locator('#assistant-messages').innerText();
  const paths:string[]=[];
  p.on('request',req=>{if(req.url().includes('/api/'))paths.push(req.url())});
  for(const i of [0,1]){
    const reply=response.nth(i);
    const shortcuts=reply.locator('.answer-citations');
    assert.match(await shortcuts.innerText(),/3 条证据/);
    await shortcuts.press('Enter');
    await focused(reply.locator('.assistant-references a').first());
    const ref=reply.locator('a').filter({hasText:'ev-stockout-2'});
    await ref.press('Enter');
    const back=p.locator('#back-to-answer');
    await back.waitFor();
    assert.ok(await back.evaluate(button=>button.closest('details')!.id.endsWith('/ev-stockout-2')));
    assert.match(await back.innerText(),/返回.*回答/);
    if(i===0)await back.press('Enter');else await p.goBack();
    await p.waitForURL('**/#assistant');await focused(ref);
    assert.equal(await p.locator('#back-to-answer').count(),0);
    assert.equal(await p.inputValue('#assistant-input'),draft);
    assert.equal(await p.locator('#assistant-messages').innerText(),transcript);
  }
  assert.deepEqual(paths,[]);
  assert.deepEqual(await data(),before);
});

test('R432–434: a delayed follow-up cannot steal evidence focus and direct history visits never acquire the old return point',async t=>{
  const {p,base,compare,focused}=await work(t,344);
  await compare();
  const first=p.locator('.assistant-references a').first();
  const url=base+'/'+await first.getAttribute('href');
  let release!:()=>void;
  const hold=new Promise<void>(resolve=>{release=resolve});
  t.after(()=>release());
  await p.route('**/api/assistant/messages',async r=>{
    const response=await r.fetch();
    await hold;await r.fulfill({response});
  },{times:1});
  const waiting=p.waitForRequest('**/api/assistant/messages');
  await p.click('#assistant-compare');await waiting;
  await first.click();
  await p.waitForSelector('#back-to-answer');
  const reader=p.locator('#evidence-list details[open] select').first();
  await reader.focus();
  release();
  await p.waitForFunction(()=>document.querySelectorAll('.assistant-references').length===2);
  assert.ok(await reader.evaluate(el=>el===document.activeElement));
  await p.click('#back-to-answer');await focused(first);
  await p.goto(url);await p.waitForSelector('#evidence-list details[open]');
  assert.equal(await p.locator('#back-to-answer').count(),0);
  await p.goto(base+'/#assistant');await first.click();await p.waitForSelector('#back-to-answer');
  await p.goto(base+'/#workbench');await p.selectOption('#demo-sample','04');await p.click('#demo-run');
  await p.waitForSelector('#report-link:visible');
  assert.equal(await p.locator('#back-to-answer').count(),0);
  await p.goto(base+'/#assistant');
  assert.equal(await p.locator('.assistant-references').count(),0);
});
