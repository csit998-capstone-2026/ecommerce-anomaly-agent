import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium,type Browser} from 'playwright-core';
let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
const results=JSON.parse(await readFile('eval/results/ledger-review.json','utf8'));

for(const width of [320,1280])test('F83–85 offline workload, conflict and clock evidence at '+width,async t=>{
  const p=await browser.newPage({offline:true,reducedMotion:'reduce',viewport:{width,height:800}});
  const url=pathToFileURL(resolve('offline/ledger-review.html')).href;
  p.setDefaultTimeout(4000);
  const errors:string[]=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  p.on('request',r=>{if(r.url()!==url)errors.push(r.url())});
  t.after(async()=>{await p.close();assert.deepEqual(errors,[])});
  await p.goto(url);
  async function fits(){
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  }
  const see=(id:string,w:string)=>p.locator('#'+id).filter({hasText:w}).waitFor();
  for(const mode of ['capacity',...(results.long?['long']:[])]){
    if(results.long)await p.selectOption('#run-mode',mode);
    else assert.ok(await p.locator('#run-mode').isHidden());
    await see('summary','2,251');
    await see('summary',String(results[mode].stats.primary)+' / 500');
    await p.locator('#round-number').press('Home');
    await see('step','第 1 轮');await see('step','核实中');
    await p.locator('#round-number').press('ArrowRight');await see('step','已办结');
    await p.locator('#milestone').press('Enter');await see('step','第 25 轮');await see('step','重启');
    await p.locator('#round-number').press('End');
    await see('step','第 500 轮');await see('step','2,250');
    await see('capacity-end','2,251');await see('capacity-end','409');
    await fits();
  }
  for(const method of ['now','turn','fresh','warm']){
    const ref=results.contention.byMethod[method];
    await p.selectOption('#connection',method);
    await see('role-result','最后重放方');
    assert.equal(await p.locator('[data-role=receipt]').innerText(),ref.receipt+' / 120');
    await see('role-result',String(ref.changed.toA+ref.changed.toB)+' / 60');
    await p.selectOption('#server-pair','2');
    assert.equal(await p.locator('[data-role=maker]').innerText(),results.contention.byPair[2][method].maker+' / 24');
    await p.selectOption('#server-pair','all');
    await fits();
  }
  await p.selectOption('#trial','repeat');
  await see('outcome','只留汇总');
  assert.equal(await p.locator('[data-role=maker]').innerText(),results.repeat.byMethod.warm.maker+' / 120');
  await p.selectOption('#trial','initial');
  const original=(await readFile('eval/results/day-change.ndjson','utf8')).trimEnd().split('\n').map(row=>JSON.parse(row));
  assert.ok(results.day);await p.locator('#calendar summary').press('Enter');await see('day-counts',results.day.target);
  for(const k of ['early','before','after','restored']){
    await p.selectOption('#clock-phase',k);
    await see('clock-view','上海');
    await see('clock-view','UTC');
    const cards=p.locator('#clock-view article');
    assert.equal(await cards.count(),3);
    for(const [index,v] of original.find(r=>r.stage===k).views.entries()){
      const card=cards.nth(index);
      assert.ok((await card.innerText()).includes(v.day));
      const text=await card.locator('dd').allTextContents();
      assert.deepEqual(text,[v.only===1?'甲':v.only===2?'乙':'请核对',
        ...v.counts.map((n:number)=>n+' 项'),v.connection?'读取异常':'无异常提示']);
      assert.equal((await card.innerText()).includes('均保留'),v.editor&&v.filter&&v.focus&&v.visible);
    }
    await fits();
  }
  await p.locator('a[href="#copies"]').press('Enter');
  const trace=(await readFile('eval/results/desk-copies.ndjson','utf8')).trim().split('\n').slice(1,-1).map(s=>JSON.parse(s));
  assert.equal(trace.length,64);
  assert.equal(await p.inputValue('#copy-action'),'attach');
  assert.equal(await p.inputValue('#copy-sequence'),'part');
  for(const a of ['attach','start','finish','create'])for(const group of ['part','prior','later','concurrent']){
    await p.selectOption('#copy-action',a);await p.selectOption('#copy-sequence',group);
    const subset=trace.filter(r=>r.action===a&&r.order===group);
    assert.equal(subset.length,4);
    await see('copy-brief','新版本 '+subset.filter(r=>r.depth===r.after).length+' / 4');
    for(const row of subset){
      await p.selectOption('#copy-round',String(row.n));
      const v=(n:number)=>n?'第 '+n+' 版':'尚未登记';
      await see('copy-step',v(row.depth));
      await see('copy-step',row.counts.events.toLocaleString('en-US')+' 条');
      await see('copy-step',row.reviewed.receipts.toLocaleString('en-US')+' 份');
      await see('copy-step','首次回调');
      await see('copy-step',row.when.send.toLocaleString('en-US')+' 微秒');
      await see('copy-step',row.when.ack.toLocaleString('en-US')+' 微秒');
    }
    await fits();
  }
  await p.emulateMedia({media:'print'});await p.setViewportSize({width:760,height:1050});await fits();
});
