import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {buildPage,workerSource} from '../standalone-site.ts';
import {questions} from './service.ts';
import type {Patch} from './cases.ts';

type Open=(input:unknown,report:unknown,patch?:Patch)=>Promise<any>;
const site='offline/diagnose.html';
export async function workers(){
  const body=await readFile(site,'utf8');
  assert.ok(body===await buildPage(),'Rebuild the delivery before running revision checks');
  const start='\nlaunchLocal(',pos=body.lastIndexOf(start);
  assert.ok(pos>0);
  const end=body.indexOf(');</script>',pos);
  assert.ok(end>pos,'Unknown entry script');
  const [{review},base]=JSON.parse('['+body.slice(pos+start.length,end)+']');
  assert.ok(base===await workerSource());
  assert.ok(review.boundary>0&&review.boundary<base.length&&review.extension.includes('createUpdate('));
  return {base,revision:base.slice(0,review.boundary)+review.extension};
}

// The browser executes both workers embedded inside the file, without a Node
// evaluator or a loopback call made by the file.
export async function pairedFile<T>(visit:(run:Open)=>Promise<T>){
  const url=pathToFileURL(resolve(site)).href;
  const bytes=await workers(),browser=await chromium.launch();
  try{
    const page=await browser.newPage({offline:true,timezoneId:'Asia/Shanghai',locale:'zh-CN'});
    const errors:string[]=[];
    page.on('request',r=>{if(r.url()!==url&&!r.url().startsWith('blob:'))errors.push('request')});
    page.on('pageerror',()=>errors.push('script'));page.on('console',m=>{if(m.type()==='error')errors.push('console')});
    await page.goto(url);
    const embedded=await page.evaluate(()=>{
      const text=document.scripts[0]!.textContent!.trimEnd(),marker='\nlaunchLocal(';
      const [{review},base]=JSON.parse('['+text.slice(text.lastIndexOf(marker)+marker.length,-2)+']');
      return (window as any).pair={base,revision:base.slice(0,review.boundary)+review.extension};
    });
    assert.ok(embedded.base===bytes.base&&embedded.revision===bytes.revision);
    const res=await visit(async(input,report,patch)=>{
      const raw=await page.evaluate(async({input,report:r,patch,questions}:any)=>{
        const blob=(o:unknown)=>new Blob([JSON.stringify(o)],{type:'application/json'});
        const dataset=blob(input),scope={runId:r.runId,inputVersion:r.inputVersion};
        const rejected=async(p:Promise<any>,expected:RegExp)=>{
          try{await p;return false}catch(e){if(!(e instanceof Error)||!expected.test(e.message))throw e;return true}
        };
        async function withWorker(which:string,work:(send:(x:any)=>Promise<any>,log:any[])=>Promise<any>){
          const uri=URL.createObjectURL(new Blob([(window as any).pair[which]],{type:'text/javascript'}));
          const w=new Worker(uri);URL.revokeObjectURL(uri);
          let serial=0;
          const calls=new Map(),log:any[]=[];
          w.onmessage=({data:x})=>{
            if(x.progress){log.push(x.progress);return}
            const f=calls.get(x.seq);if(!f)throw Error('No pending command');
            calls.delete(x.seq);f(x);
          };
          w.onerror=w.onmessageerror=()=>{for(const f of calls.values())f({error:'Worker stopped'});calls.clear()};
          const send=(action:any)=>new Promise<any>((resolve,reject)=>{
            const seq=++serial,timeout=setTimeout(()=>reject(Error('Worker deadline')),45000);
            calls.set(seq,(m:any)=>{clearTimeout(timeout);if(m.error)reject(Error(m.error));else resolve(m.data)});
            w.postMessage({seq,action});
          });
          try{return await work(send,log)}finally{w.terminate()}
        }
        const x=await withWorker('revision',async(send,progress)=>{
          const plan=await send({type:'prepare',...scope,original:dataset,file:blob(r)});
          if(!patch)return {plan,progress};
          const time=(iso:string)=>{
            const d=new Date(iso);
            if(d.getTimezoneOffset()!==-480)throw Error('Unknown test zone');
            return new Date(+d+8*3600000).toISOString().slice(0,16);
          };
          const form={source:patch.source,updated:time(patch.sourceUpdatedAt),fetched:time(patch.fetchedAt),
            values:plan.slots.map((s:any)=>String(patch.entries.find((v:any)=>
              s.metric===v.metric&&s.observedDate===v.observedDate)?.value??''))};
          const show=()=>send({type:'preview-update',...scope,form});
          const approve=(ticket:any)=>send({type:'confirm-update',...scope,form,ticket});
          const stale=await show();
          await send({type:'revoke',...scope});
          const preview=await show();
          const obsolete=await rejected(approve(stale.ticket),/原件或预览/);
          const mismatch=await rejected(approve({...preview.ticket,childVersion:r.inputVersion}),/原件或预览/);
          if(progress.length||!obsolete||!mismatch)throw Error('Unexpected revision before confirmation');
          const all=await Promise.all([1,2,3].map(()=>approve(preview.ticket))),view=all[0];
          if(all.some(z=>JSON.stringify(z)!==JSON.stringify(view)))throw Error('Different receipts for one change');
          const live={runId:view.runId,inputVersion:view.inputVersion};
          const exported=async(which:string)=>JSON.parse(await send({type:'export',which,...live}));
          const replies=[];
          for(const text of questions)replies.push(await send({type:'question',...live,text}));
          return {plan,progress,obsolete,mismatch,preview,view,replies,confirmations:all.length,
            source:await exported('input'),report:await exported('report'),
            former:await exported('previous-input'),earlier:await exported('previous-report')};
        });
        if(!patch)return JSON.stringify(x);
        const reopened=await withWorker('base',async(send,events)=>{
          const v=await send({type:'open',file:blob(x.report)});
          const pair=(file:Blob)=>send({type:'match',runId:v.runId,inputVersion:v.inputVersion,file});
          const refused=await rejected(pair(dataset),/原件版本/);
          const paired=await pair(blob(x.source));
          if(events.length)throw Error('Reopening an archive performed reads');
          return {rejected:refused,paired,reopened:v};
        });
        return JSON.stringify({...x,...reopened});
      },{input,report,patch,questions});
      assert.deepEqual(errors,[]);return JSON.parse(raw);
    });
    assert.deepEqual(errors,[]);return res;
  }finally{await browser.close()}
}
