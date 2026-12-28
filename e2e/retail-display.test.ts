import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium,type Browser} from 'playwright-core';
import {material,presentation} from '../scripts/retail-display.ts';
const result=await material();
let browser:Browser;
before(async()=>{browser=await chromium.launch()});
after(async()=>{await browser.close()});
const f=(n:number)=>n.toLocaleString('en-US');
const pct=(n:number|null)=>n===null?'无分母':(100*n).toFixed(1)+'%';
for(const width of [320,1280])test('W23–W27: follow the later weeks, switch every denominator offline, change views by keyboard at '+width,async t=>{
  const p=await browser.newPage({offline:true,reducedMotion:'reduce',viewport:{width,height:850}});
  const url=pathToFileURL(resolve('offline/sales-evidence.html')).href;
  const errors:string[]=[];
  p.setDefaultTimeout(3500);
  p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  p.on('request',r=>{if(r.url()!==url)errors.push(r.url())});
  t.after(async()=>{await p.close();assert.deepEqual(errors,[])});
  await p.goto(url);
  const fits=async()=>assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  const txt=(selector:string)=>p.locator(selector).innerText();
  assert.match(await txt('#count'),/27,736/);
  assert.match(await txt('#constraint'),/实体零售/);assert.match(await txt('#constraint'),/因果/);
  assert.match(await txt('#card-steady'),/精确率/);assert.match(await txt('#card-steady'),/召回率/);
  assert.match(await txt('#fair-delta'),/少 11 次/);assert.match(await txt('#conclusion'),/未达到/);
  await fits();
  await p.locator('input[name=phase]:checked').press('ArrowRight');
  assert.ok(await p.locator('input[value=development]').isChecked());
  assert.match(await txt('#count'),/9,657/);await fits();
  for(const id of ['details','history','variation','calibration'])await p.locator('#'+id+' summary').press('Enter');
  for(const phase of ['confirmation','development'] as const)
  for(const group of ['main','sparse'] as const)for(const goal of ['both','total'] as const){
    for(const [name,value] of Object.entries({phase,group,goal}))await p.locator('input[name='+name+'][value='+value+']').check();
    const v=presentation(result[phase],group,goal);
    const base=await txt('#count');
    assert.ok(base.includes(f(v.population.n))&&base.includes(f(v.population[goal])));
    assert.ok(base.includes(group==='main'?'主组':'稀疏组')&&base.includes(goal==='both'?'每周都过线':'两周合计过线'));
    const delta=v.metrics.steady.correct-v.metrics.pooled.correct;
    assert.ok((await txt('#fair-delta')).includes(delta?(delta>0?'多 ':'少 ')+f(Math.abs(delta))+' 次':'次数相同'));
    for(const id of ['both','steady'] as const){
      const x=v.metrics[id],selector='#card-'+id;
      assert.equal(await txt(selector+' [data-precision]'),pct(x.precision));
      assert.equal(await txt(selector+' [data-recall]'),pct(x.recall));
      const raw=await txt(selector);
      for(const n of [x.selected,x.correct,x.missed,x.falsePositive])assert.ok(raw.includes(f(n)));
    }
    for(const [id,r] of Object.entries(v.metrics)){
      const row=await txt('#policy-'+id);
      for(const token of [f(r.selected),f(r.correct),pct(r.precision),pct(r.recall),pct(r.f1)])assert.ok(row.includes(token),id+' '+token);
    }
    assert.equal(await p.locator('#slot-view [data-row]').count(),v.slots.length);
    assert.equal(await p.locator('#store-view [data-row]').count(),10);
    assert.equal((await txt('#conclusion')).includes('未达到'),!!v.gate);
    assert.ok((await txt('#origin')).includes(f(v.http.tasks)+' 个任务'));
    assert.ok((await txt('#matched')).includes(f(v.matches.groups)+' 组'));
    assert.ok((await txt('#scope')).includes(phase==='development'?'2015-03-02':'2015-06-22'));
    await fits();
  }
  await p.emulateMedia({media:'print'});await p.setViewportSize({width:760,height:990});await fits();
  for(const id of ['#scope','#count','#constraint','#conclusion'])assert.ok(await p.locator(id).isVisible());
});
