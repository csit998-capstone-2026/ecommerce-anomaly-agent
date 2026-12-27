import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {buildPage,workerSource} from '../standalone-site.ts';
import {questions} from './compare.ts';

// Run the worker copied inside the delivery file. This harness never imports
// the engine as an executable Node substitute for the browser.
export async function inFile<T>(visit:(sample:(input:unknown,other:unknown,counter:unknown)=>Promise<any>)=>Promise<T>){
  const buffer=await readFile('offline/diagnose.html','utf8');
  assert.ok(buffer===await buildPage(),'Build the exact delivery file before replay');
  const temp=await mkdtemp(join(tmpdir(),'offline-replay-'));
  const path=join(temp,'单品分析 01.html'),url=pathToFileURL(path).href;
  try{
    await writeFile(path,buffer,{flag:'wx',mode:0o600});
    const browser=await chromium.launch();
    try{
      const page=await browser.newPage({offline:true,timezoneId:'Asia/Shanghai',locale:'zh-CN'});
      const problems:string[]=[];
      page.on('request',r=>{if(!r.url().startsWith('blob:')&&r.url()!==url)problems.push(r.method())});
      page.on('pageerror',()=>problems.push('script'));
      page.on('console',m=>{if(m.type()==='error')problems.push('console')});
      await page.goto(url);
      assert.ok(await page.isEnabled('#example2'));
      const embedded=await page.evaluate(()=>{
        const s=document.scripts[0]!.textContent!.trimEnd(),marker='\nlaunchLocal(';
        const pos=s.lastIndexOf(marker);
        if(pos<0||!s.endsWith(');'))throw Error('Missing worker');
        const [,payload]=JSON.parse('['+s.slice(pos+marker.length,-2)+']');
        (window as any).payload=payload;
        return payload;
      });
      assert.ok(embedded===await workerSource(),'Worker differs from original');
      const result=await visit(async(input,other,counter)=>{
        const raw=await page.evaluate(async p=>{
          const file=(x:unknown)=>new Blob([JSON.stringify(x)],{type:'application/json'});
          const origin=file(p.input),wrong=file(p.other);
          type Send=(action:any)=>Promise<any>;
          const scenario=async(callback:(send:Send,progress:any[])=>Promise<any>)=>{
            const url=URL.createObjectURL(new Blob([(window as any).payload],{type:'text/javascript'}));
            const worker=new Worker(url);URL.revokeObjectURL(url);
            const waiting=new Map(),progress:any[]=[];
            let ordinal=0;
            worker.onmessage=({data:m})=>{
              if(m.progress){progress.push(m.progress);return}
              const slot=waiting.get(m.seq);
              if(!slot)throw Error('Unexpected response');
              waiting.delete(m.seq);
              slot(m);
            };
            worker.onerror=()=>{for(const f of waiting.values())f({transport:true});waiting.clear()};
            const send:Send=action=>new Promise((resolve,reject)=>{
              const seq=++ordinal;
              const timer=setTimeout(()=>reject(Error('Worker deadline')),45000);
              waiting.set(seq,(m:any)=>{
                clearTimeout(timer);
                if(m.transport)reject(Error('Worker stopped'));
                else if(m.error)reject(new Error(m.error));
                else resolve(m.data);
              });
              worker.postMessage({seq,action});
            });
            try{return await callback(send,progress)}finally{worker.terminate()}
          };
          const collect=async(send:Send,view:any)=>{
            const scope={runId:view.runId,inputVersion:view.inputVersion};
            const answers:any[]=[],rows:any[]=[];
            for(const [i,text] of p.questions.entries()){
              const topic=i===2?answers[i-1].topic:undefined;
              answers.push(await send({...scope,type:'question',text,topic}));
            }
            for(const {id} of view.evidence)rows.push([id,await send({...scope,type:'evidence',key:id})]);
            return {view,answers,rows};
          };
          const {live,confirmed,progress,report,original}=await scenario(async(send,events)=>{
            const preview=await send({type:'input',file:origin});
            if(preview.phase!=='preview')throw Error('No preflight');
            const start={type:'start',inputVersion:preview.inputVersion};
            const [a,b]=await Promise.all([send(start),send(start)]);
            const download=async(which:string)=>JSON.parse(await send({type:'export',which,
              runId:a.runId,inputVersion:preview.inputVersion}));
            return {progress:events,live:await collect(send,a),confirmed:JSON.stringify(a)===JSON.stringify(b),
              report:await download('report'),original:await download('input')};
          });
          const reopen=(body:unknown)=>scenario(async(send,events)=>{
            const view=await send({type:'open',file:file(body)});
            const match=(item:Blob)=>send({type:'match',file:item,runId:view.runId,inputVersion:view.inputVersion});
            const matched=await match(origin);
            const badOrigin=await match(wrong).then(()=>false,e=>/原件版本/.test(e.message));
            return {...await collect(send,view),progress:events,matched,badOrigin};
          });
          const saved=await reopen(report),copy=await reopen(p.counter);
          const rejected=await scenario(async(send,events)=>{
            const body={...(p.counter as any),recommendation:'不符合这份报告的建议'};
            const error=await send({type:'open',file:file(body)}).then(()=>false,e=>/报告不完整/.test(e.message));
            return error&&events.length===0;
          });
          return JSON.stringify({live,confirmed,progress,report,original,saved,counter:copy,rejected});
        },{input,other,counter,questions});
        assert.deepEqual(problems,[]);
        return JSON.parse(raw);
      });
      assert.deepEqual(problems,[]);
      return result;
    }finally{await browser.close()}
  }finally{await rm(temp,{recursive:true,force:true})}
}
