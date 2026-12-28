import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Page} from 'playwright-core';
import {start} from './operator-service.ts';

const endpoint='/api/assistant/messages';
const follow='那它有什么反证？';
test('R155/157: independent topics for the same report, no additional access or cross-report continuity',async t=>{
  const {submit,call,finished}=await start(t);
  const [a,b]=await Promise.all(['a','b'].map(async key=>finished((await submit('discussion-'+key)).data.statusUrl)));
  const before=(await call('/api/operations')).data;
  const topics=await Promise.all(['缺货','促销','访客流量','价格','支付转化'].map(async word=>{
    const start=await call(endpoint,{runId:a.runId,message:word+'是不是主因？'});
    assert.equal(start.status,200);
    const topic=start.data.topic;
    assert.equal(topic.runId,a.runId);
    assert.equal(topic.inputVersion,a.inputVersion);
    return topic;
  }));
  assert.equal(new Set(topics.map(topic=>topic.subject)).size,5);
  for(const topic of topics.reverse()){
    const again=await call(endpoint,{runId:a.runId,message:follow,topic});
    assert.equal(again.status,200);assert.deepEqual(again.data.topic,topic);
    assert.equal(again.data.continued,true);
    if(topic.subject==='stockout')assert.deepEqual(again.data.referenceIds,['ev-stockout-2']);
  }
  const topic=topics[0];
  for(const [extra,status,code] of [
    [{topic},400,'BAD_TOPIC'],
    [{runId:a.runId,topic:{...topic,prompt:'extra'}},400,'BAD_TOPIC'],
    [{runId:b.runId,topic},409,'TOPIC_MISMATCH'],
    [{runId:a.runId,topic:{...topic,inputVersion:'0'.repeat(64)}},409,'TOPIC_MISMATCH'],
  ] as const){
    const reply=await call(endpoint,{message:follow,...extra});
    assert.equal(reply.status,status);assert.equal(reply.data.code,code);
    assert.ok(!reply.data.answer);
  }
  const after=(await call('/api/operations')).data;
  assert.equal(after.adapters.calls,before.adapters.calls);
  assert.equal(after.counts.accepted,before.counts.accepted);
  assert.doesNotMatch(JSON.stringify(after),/那它有什么反证|是不是主因/);
});

async function select(page:Page,runId:string){
  await page.goto('#workbench');
  await page.click('#run-history [data-run-id="'+runId+'"]');
  await page.waitForSelector('#report-link[href="/api/runs/'+runId+'/report"]');
  await page.click('#result-ask');
  await page.locator('#assistant-readings button').first().waitFor();
}
async function ask(page:Page,message:string){
  await page.fill('#assistant-input',message);
  await page.click('#assistant-send');
  await page.waitForSelector('#assistant-send:enabled');
}

test('R156–158: two tabs keep separate focus, explicit changes replace it, ending a topic retains earlier messages',async t=>{
  const {base,submit,finished}=await start(t);
  const a=await finished((await submit('focus-tabs')).data.statusUrl);
  const browser=await chromium.launch();t.after(()=>browser.close());
  const pages=await Promise.all(['缺货','流量'].map(async word=>{
    const page=await browser.newPage({baseURL:base+'/',reducedMotion:'reduce',viewport:{width:338,height:752}});
    page.setDefaultTimeout(5500);
    await page.goto('/#workbench');
    await select(page,a.runId);
    await ask(page,word+'是不是主因？');
    assert.match(await page.innerText('#assistant-topic'),new RegExp(word));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    return page;
  }));
  await Promise.all(pages.map(async(page,i)=>{
    const sent=page.waitForRequest(r=>r.url().endsWith(endpoint));
    await page.click('#assistant-counter');
    await page.waitForSelector('#assistant-send:enabled');
    assert.deepEqual((await sent).postDataJSON(),{message:follow,runId:a.runId,topic:{
      runId:a.runId,inputVersion:a.inputVersion,subject:i?'traffic_decline':'stockout'}});
    assert.match(await page.innerText('#assistant-topic'),i?/流量/:/缺货/);
  }));
  const [one,two]=pages;
  const transcript=await one.innerText('#assistant-messages');
  await one.click('#assistant-end-topic');
  assert.equal(await one.innerText('#assistant-messages'),transcript);
  assert.equal(await one.isVisible('#assistant-topic'),false);
  await ask(one,follow);assert.match(await one.innerText('#assistant-messages'),/请.*原因/);
  await ask(two,'价格能解释下降吗？');
  assert.match(await two.innerText('#assistant-topic'),/价格/);
  await ask(two,'价格和促销有什么证据？');
  assert.equal(await two.isVisible('#assistant-topic'),false);
  await ask(two,follow);assert.match(await two.innerText('#assistant-messages'),/请.*原因/);
});

test('R156: short mobile answer and citation fit together, shortcut never sends or discards the unsent draft',async t=>{
  const {base}=await start(t);
  const browser=await chromium.launch();t.after(()=>browser.close());
  const page=await browser.newPage({reducedMotion:'reduce',viewport:{width:375,height:775}});
  page.setDefaultTimeout(6000);
  await page.goto(base+'/#assistant');
  await page.click('#assistant-demo');await page.waitForSelector('#assistant-readings button');
  await ask(page,'缺货是不是主因？');
  const draft='我还想问下周一和周末…';
  await page.fill('#assistant-input',draft);
  for(const fail of [false,true]){
    if(fail)await page.route('**'+endpoint,r=>r.fulfill({status:503,json:{error:'temporary'}}),{times:1});
    const request=page.waitForRequest(r=>r.url().endsWith(endpoint));
    await page.click('#assistant-counter');await page.waitForSelector('#assistant-send:enabled');
    assert.equal((await request).postDataJSON().message,follow);
    assert.equal(await page.inputValue('#assistant-input'),draft);
    assert.ok(!(await page.innerText('#assistant-messages')).includes(draft));
    if(!fail){
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.equal(await page.evaluate(()=>{
        const log=document.querySelector('#assistant-messages')!;
        const article=log.lastElementChild!;
        const link=article.querySelector('.assistant-references a')!.getBoundingClientRect();
        const box=log.getBoundingClientRect();
        return article.querySelector('p')!.getBoundingClientRect().top>=box.top-1&&link.bottom<=box.bottom+1;
      }),true);
    }
  }
});

test('R156: reject a changed focus or unrelated citation, ignore delayed replies after changing report',async t=>{
  const {base,submit,finished,call}=await start(t);
  const a=await finished((await submit('focus-a')).data.statusUrl);
  const b=await finished((await submit('focus-b',(await call('/api/datasets/samples/01')).data)).data.statusUrl);
  const browser=await chromium.launch();t.after(()=>browser.close());
  const page=await browser.newPage({baseURL:base+'/',reducedMotion:'reduce'});
  page.setDefaultTimeout(6000);
  await page.goto('/#workbench');
  await select(page,a.runId);
  for(const bad of [{subject:'traffic_decline'},{subject:'unknown'},{runId:b.runId},{inputVersion:b.inputVersion},null]){
    await ask(page,'缺货是不是主因？');
    await page.route('**'+endpoint,async r=>{
      const body=await (await r.fetch()).json();
      await r.fulfill({json:{...body,answer:'forged topic',...(bad?{topic:{...body.topic,...bad}}:{referenceIds:['ev-traffic_decline-1']})}});
    },{times:1});
    await ask(page,follow);
    assert.match(await page.innerText('#assistant-feedback'),/不一致|不匹配/);
    assert.doesNotMatch(await page.innerText('#assistant-messages'),/forged topic/);
    assert.equal(await page.isVisible('#assistant-topic'),false);
  }
  await ask(page,'缺货是不是主因？');
  const delayed=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
  await page.route('**'+endpoint,async r=>{
    const response=await r.fetch();started.resolve();await delayed.promise;
    await r.fulfill({json:{...await response.json(),answer:'stale-answer'}});
  },{times:1});
  await page.click('#assistant-counter');await started.promise;
  const reply=page.waitForResponse(r=>r.url().endsWith(endpoint));
  await select(page,b.runId);
  delayed.resolve();await (await reply).finished();
  await ask(page,follow);
  assert.equal(await page.isVisible('#assistant-topic'),false);
  assert.doesNotMatch(await page.innerText('#assistant-messages'),/stale-answer/);
  assert.match(await page.innerText('#assistant-messages'),/请.*原因/);
});
