import assert from 'node:assert/strict';
import {chromium,type Browser,type Page} from 'playwright-core';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {meter,start,items,ref,prefix,packet,type Server} from '../desk-study/client.ts';
import {iso,nextBoundary,type Mode} from './audit.ts';

async function prepare(server:Server,target:number){
  const m=meter(),raw=await packet();
  const ids:string[]=[];
  for(let i=0;i<3;i++){
    const job=await m.diagnose(server,raw,i+1);
    const note={owner:'练习'+i,note:'核对销售',due:iso(target+(i===1?8:0)*3600000)};
    const {data}=await m.send(server,{path:prefix,key:randomUUID(),body:{...ref(job),...note}},201);
    ids.push(data.id);
    if(i===2){
      const save=(body:object,version:number)=>m.send(server,{path:items(data.id),key:randomUUID(),body,version},201);
      await save({...note,action:'start'},1);
      await save({...note,action:'finish',due:null},2);
    }
  }
  const list=async()=>(await m.call(server,prefix)).data;
  const initial=await list();
  assert.equal(initial.count,3);
  assert.deepEqual((await m.call(server,prefix+'/stats')).data.totals,{items:3,events:5,closed:1});
  return {ids,unchanged:async()=>JSON.stringify(await list())===JSON.stringify(initial)};
}
const draft='保留这份说明';
const dayChange=(p:Page)=>p.evaluate(()=>(window as any).dayProbe as {day:string;at:number}[]);
async function openWindow(browser:Browser,server:Server,j:number,mode:Mode,target:number){
  const ctx=await browser.newContext({timezoneId:j===2?'UTC':'Asia/Shanghai',
    reducedMotion:'reduce',viewport:{width:j===1?355:1210,height:818}});
  const p=await ctx.newPage(),counts={lists:0,stats:0,failures:0,errors:0,other:0,writes:0};
  p.setDefaultTimeout(9000);
  p.on('pageerror',()=>counts.errors++);
  p.on('request',r=>{
    const url=new URL(r.url());
    if(url.origin!==server.base)counts.other++;
    if(r.method()!=='GET')counts.writes++;
    if(url.pathname===prefix)counts.lists++;
    if(url.pathname===prefix+'/stats')counts.stats++;
  });
  p.on('requestfailed',r=>{
    if([prefix,prefix+'/stats'].includes(new URL(r.url()).pathname))counts.failures++;
    else counts.errors++;
  });
  p.on('response',r=>{if(!r.ok()&&r.status()!==304)counts.errors++});
  if(mode==='controlled')await p.clock.install({time:new Date(target-210000)});
  await p.goto(server.base+'/followup');
  await p.locator('#quick-open b').filter({hasText:'2'}).waitFor();
  await p.click('#quick-today');await p.fill('#search','核对');
  await p.locator('#items button').click();await p.waitForSelector('#record:visible');
  await p.fill('#note',draft);
  await p.evaluate(()=>{
    const node=document.querySelector('#desk-date')!;
    let previous=node.textContent;
    const history:{day:string;at:number}[]=[];
    (window as any).dayProbe=history;
    new MutationObserver(()=>{
      if(previous!==node.textContent){
        previous=node.textContent;
        history.push({day:previous!,at:Date.now()});
      }
    }).observe(node,{childList:true,subtree:true,characterData:true});
  });
  return {p,ctx,counts};
}
async function sample(p:Page,ids:string[]){
  return p.evaluate(({ids,draft})=>{
    const value=(s:string)=>(document.querySelector(s) as HTMLInputElement)?.value;
    const visible=(s:string)=>!!(document.querySelector(s) as HTMLElement)?.offsetHeight;
    const active=document.querySelectorAll<HTMLElement>('#items [data-item]');
    const only=active.length===1?ids.indexOf(active[0]!.dataset.item!)+1:0;
    const counts=['open','late','today','closed'].map(s=>Number(document.querySelector('#quick-'+s+' b')?.textContent));
    return {at:Date.now(),day:document.querySelector('#desk-date')?.textContent,counts,only,
      editor:visible('#editor[open]')&&location.hash==='#item/'+ids[0]&&value('#note')===draft,
      filter:value('#search')==='核对'&&value('#time')==='today'&&value('#phase')==='',
      visible:!document.hidden,focus:document.activeElement===document.querySelector('#note'),connection:visible('#read-health')};
  },{ids,draft});
}
export async function observe(mode:Mode,digest:string,append:(line:string)=>Promise<void>){
  const target=mode==='natural'?nextBoundary(Date.now()):Date.parse('2026-12-27T16:00:00Z');
  const emit=(row:object)=>append(JSON.stringify(row)+'\n');
  const root=await mkdtemp(join(tmpdir(),'ledger-day-'));
  let server:Server|undefined,browser:Browser|undefined;
  try{
    await mkdir(join(root,'data'));server=await start(root);browser=await chromium.launch();
    await emit({stage:'start',target,digest,browser:browser.version(),mode});
    const {ids,unchanged}=await prepare(server,target);
    const windows=await Promise.all([0,1,2].map(j=>openWindow(browser!,server!,j,mode,target)));
    const take=async(stage:string)=>emit({stage,views:await Promise.all(windows.map(w=>sample(w.p,ids)))});
    const wait=async(offset:number)=>{
      if(mode==='natural'){
        while(Date.now()<target+offset)await delay(Math.max(1,target+offset-Date.now()));
      }else{
        await Promise.all(windows.map(async({p})=>{
          const now=await p.evaluate(()=>Date.now());
          await p.clock.fastForward(Math.max(1,target+offset-now));
        }));
      }
    };
    const begin=performance.now();
    await take('early');
    await wait(-90000);await windows[1]!.ctx.setOffline(true);
    if(mode==='controlled'){
      await wait(-58000);
      await windows[1]!.p.waitForSelector('#read-health:visible');
      await wait(-26000);
    }
    await wait(-5000);await take('before');
    await wait(5000);await take('after');
    await wait(10000);await windows[1]!.ctx.setOffline(false);
    await wait(55000);
    if(mode==='controlled')await windows[1]!.p.waitForSelector('#read-health',{state:'hidden'});
    await take('restored');
    const elapsed=mode==='natural'?Math.round(performance.now()-begin):null;
    const logs=await Promise.all(windows.map(async w=>({change:await dayChange(w.p),...w.counts})));
    await emit({stage:'end',elapsed,unchanged:await unchanged(),windows:logs});
  }finally{
    try{await browser?.close()}finally{
      try{await server?.stop()}finally{await rm(root,{recursive:true,force:true})}
    }
  }
}
