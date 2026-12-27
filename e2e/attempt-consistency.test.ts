import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {start} from './operator-service.ts';
import {confirmationData} from '../scripts/confirmation.ts';
import {casesFor} from '../scripts/market/generate.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {createJsonReadOnlyTools} from '../src/data/json-tools.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {matchesTask,readDetails,samePublication} from '../web/runtime-ui.js';

const passes=(job:any)=>matchesTask(job.runId,job,job.inputVersion);
function mutations(job:any){
  // Alter both report and dashboard to exercise the independent physical record.
  const variants:Record<string,(r:any)=>void>={
    previousKey:r=>r.report.inputVersion='e'.repeat(64),
    reads:r=>r.progress.reads++,
    repairs:r=>r.progress.repairs++,
    status:r=>r.progress.phase='reading',
    fewer:r=>r.readTrail.entries.pop(),
    missing:r=>delete r.readTrail,
    metric:r=>r.readTrail.entries[0].metric='price',
    route:r=>r.readTrail.entries[0].route='scan',
    us:r=>r.readTrail.entries[0].us=-1,
    activation:r=>r.report.trace.find((e:any)=>e.kind==='tool_decision').decision='block',
    changedRoute:r=>r.report.trace.find((e:any)=>e.kind==='tool_decision').route.kind='scan',
    falseFallback:r=>r.report.trace.find((e:any)=>e.kind==='tool_decision').route.fallback=true,
    unknownAction:r=>r.report.trace.find((e:any)=>e.kind==='tool_decision').decision='unrecognized',
    outOfOrder:r=>{
      const e=r.readTrail.entries;
      [e[0],e[1]]=[{...e[1],n:1},{...e[0],n:2}];
    },
    orphan:r=>{
      const q=r.report.queriedMetrics;
      const m=q.find((key:string)=>q.filter((k:string)=>k===key).length===1);
      assert.ok(m);
      q.push(m);r.dashboard.run.queryCount=q.length;r.dashboard.run.queriedMetrics=[...q];
      r.report.trace.splice(-2,0,{kind:'tool_result',metric:m,detail:'复查'});
      r.report.trace.forEach((e:any,i:number)=>e.step=i+1);
    },
    phantom:r=>{
      const q=r.report.queriedMetrics,m=q[0];
      r.report.trace.splice(-2,0,{kind:'tool_decision',metric:m,decision:'execute',detail:'extra'});
      r.report.trace.forEach((e:any,i:number)=>e.step=i+1);
    },
    clash:r=>{
      const e=r.report.trace.filter((x:any)=>x.kind==='tool_decision');
      e[1].metric=e[0].metric;r.readTrail.entries[1].metric=e[0].metric;
    },
    missingBatch:r=>r.integrity.verified--,
    corruptReason:r=>r.integrity.reasons.version++,
    reordered:r=>r.integrity.reordered=r.progress.reads+1,
  };
  return Object.entries(variants).map(([k,change])=>{
    const x=structuredClone(job);change(x);x.dashboard.trace=structuredClone(x.report.trace);
    return {k,x};
  });
}
test('R505,R507,R514–516: 23 actual failed imports recover, 35 repeats reconcile and synthetic inconsistencies fail',async t=>{
  const {submit,finished,call}=await start(t,{contextTokenCounter:await localTokenizer()});
  const set=confirmationData();
  const before=JSON.parse((await readFile('eval/archive/attempt-consistency/missed.json')).toString());
  const errors=[],restored=[];
  let reads=0,repeated=0,tests=0;
  for(const {id} of before.failures){
    const input=set.inputs.find(d=>d.diagnosisCase.caseId===id)!;
    const ticket=await submit('recheck-'+id,input,versionOf(input));
    const job=await finished(ticket.data.statusUrl);
    assert.equal(job.status,'completed');
    assert.equal(passes(job),true,id);restored.push(id);
    const rows=readDetails(job)!.rows;
    const extra=job.report.queriedMetrics.length-new Set(job.report.queriedMetrics).size;
    assert.ok(extra>0);
    assert.equal(rows.filter((r:any)=>r.use==='复查采用').length,extra);
    repeated+=extra;reads+=job.progress.reads;
    for(const {k,x} of mutations(job)){
      tests++;
      if(passes(x))errors.push([id,k]);
    }
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual([new Set(restored).size,repeated,tests],[23,35,460]);
  const ops=(await call('/api/operations')).data;
  assert.deepEqual([ops.counts.accepted,ops.adapters.calls],[23,reads]);
});

test('R504,R506,R512: a later-started request may return first and direct adapters have no path metadata',async t=>{
  const canFinish=Promise.withResolvers<void>();
  t.after(()=>canFinish.resolve());
  const api=await start(t,{snapshotProvider(input){
    const plain=createJsonReadOnlyTools(input);
    return {...plain,async queryMetric(m){
      if(m==='units_sold')await canFinish.promise;
      if(m==='visitors')setTimeout(canFinish.resolve,40);
      return plain.queryMetric(m);
    }};
  }});
  const run=await api.finished((await api.submit('out-of-order')).data.statusUrl);
  assert.equal(run.status,'completed');
  assert.deepEqual(run.readTrail.entries.slice(0,2).map((e:any)=>e.metric),['units_sold','visitors']);
  assert.deepEqual(run.report.queriedMetrics.slice(0,2),['visitors','units_sold']);
  assert.ok(passes(run));
  assert.ok(run.readTrail.entries.every((e:any)=>e.route==='adapter'));
  const changed=structuredClone(run);
  changed.readTrail.entries[0].us++;
  assert.equal(samePublication(run,changed),false);
});

test('R506,R510: repair uses a second path without treating it as a recheck, approval cannot turn into a successful read',async t=>{
  const provider=await start(t,{snapshotProvider(input,version){
    const tools=createSnapshotReadTools(input,version);
    const first=tools.routing!.routes[0]!.adapter;
    const read=first.queryMetric;
    first.queryMetric=(m,s)=>{
      if(['units_sold','visitors'].includes(m))throw Error('initial failure');
      return read(m,s);
    };
    const original=tools.queryPolicy!;
    tools.queryPolicy=(m)=>m==='stock_on_hand'?{businessRisk:1,prerequisiteMet:true}:original(m);
    return tools;
  }});
  const job=await provider.finished((await provider.submit('repair-both')).data.statusUrl);
  assert.equal(job.status,'completed');
  assert.equal(job.progress.repairs,1);
  assert.ok(passes(job));
  const view=readDetails(job)!;
  assert.deepEqual(view.rows.slice(0,4).map((row:any)=>row.use),['未采用','未采用','重试采用','重试采用']);
  assert.equal(job.readTrail.entries.at(-1).state,'approval');
  const fake=structuredClone(job);fake.readTrail.entries.at(-1).state='blocked';
  assert.equal(passes(fake),false);
});

test('R509–511: isolate a contradictory metric, retry the original receipt and view the accepted rechecks with keyboard',async t=>{
  const {base,call}=await start(t,{contextTokenCounter:await localTokenizer()});
  const browser=await chromium.launch();t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:320,height:760},reducedMotion:'reduce'});
  const errors:string[]=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(8000);
  let damaged=true;
  await p.route(/\/api\/runs\/run-[a-z0-9-]+$/,async route=>{
    const res=await route.fetch(),data=await res.json();
    if(damaged&&data.status==='completed')data.readTrail.entries[0].metric='price';
    await route.fulfill({response:res,json:data});
  });
  await p.goto(base+'/#workbench');
  await p.locator('#dataset-file:enabled').setInputFiles({name:'fixed.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify(casesFor('confirmation',4)[10]!.input))});
  await p.click('#run-button:enabled');await p.waitForSelector('#run-error:visible');
  assert.match(await p.innerText('#run-error'),/执行记录.*不一致/);
  for(const key of ['#report-link','#read-trail','#result-ask','#result-download','#result-overview'])assert.ok(!await p.isVisible(key));
  const accepted=(await call('/api/operations')).data;
  damaged=false;await p.locator('#run-button').press('Enter');
  await p.waitForSelector('#report-link:visible');
  const path=p.locator('#module-path button').nth(2);await path.press('Enter');
  await p.locator('#path-detail [aria-controls="read-trail"]').press('Enter');
  assert.equal(await p.locator('#read-trail li').count(),6);
  assert.equal(await p.locator('#read-trail li').filter({hasText:'复查采用'}).count(),2);
  assert.match(await p.innerText('#read-trail'),/缺报|缺少/);
  assert.ok(await p.locator('#read-trail').evaluate(el=>document.documentElement.scrollWidth<=innerWidth+1&&
    [...el.querySelectorAll('*')].every(n=>!n.clientWidth||n.scrollWidth<=n.clientWidth+1)));
  await p.locator('#back-to-tools').press('Enter');
  assert.ok(await path.evaluate(el=>el===document.activeElement));
  const done=(await call('/api/operations')).data;
  assert.deepEqual([accepted.counts.accepted,done.counts.accepted,accepted.adapters.calls,done.adapters.calls],[1,1,6,6]);
  assert.deepEqual(errors,[]);
});

test('R506: a verified batch discarded after a version change still requires an independent retry',async t=>{
  const api=await start(t,{diagnose(scope,tools,options){
    let changed=false;
    const selected=tools.routing!.routes[0]!,original=selected.version;
    selected.version=()=>changed?'retired':original();
    return diagnoseWithTools(scope,tools,{...options,onTrace(e){
      options?.onTrace?.(e);
      if(e.kind==='tool_decision'&&e.metric==='units_sold'&&e.decision==='execute'&&!changed){
        changed=true;
      }
    }});
  }});
  const job=await api.finished((await api.submit('early-change')).data.statusUrl);
  assert.equal(job.status,'completed');
  assert.equal(job.readTrail.entries[0].state,'verified');
  assert.equal(job.progress.repairs,1);
  assert.ok(passes(job));
  const rows=readDetails(job)!.rows;
  assert.equal(rows[0].use,'未采用');
  assert.equal(rows[2].use,'重试采用');
});
test('R506: exhausted follow-up errors do not create results or hide a legitimate partial diagnosis',async t=>{
  const api=await start(t,{snapshotProvider(input,version){
    const tools=createSnapshotReadTools(input,version);
    for(const r of tools.routing!.routes){
      const invoke=r.adapter.queryMetric;
      r.adapter.queryMetric=(m,s)=>{
        if(m==='stock_on_hand')throw Error('unavailable');
        return invoke(m,s);
      };
    }
    return tools;
  }});
  const job=await api.finished((await api.submit('no-stock')).data.statusUrl);
  assert.equal(job.status,'completed');
  assert.ok(passes(job));
  assert.equal(job.report.verification.status,'insufficient');
  assert.deepEqual(job.report.queriedMetrics,['units_sold','visitors']);
  assert.deepEqual(readDetails(job)!.rows.map((r:any)=>r.use),['首次采用','首次采用','未采用','未采用']);
});
