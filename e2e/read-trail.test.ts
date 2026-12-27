import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {start} from './operator-service.ts';
import {provider,register} from '../scripts/chain/plan.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {versionOf} from '../src/runtime/requests.ts';

test('R392–397: concurrent tasks isolate path and decision diagnostics without changing downloaded reports or receipts',async t=>{
  const [a,b]=await register();
  const {call,finished}=await start(t,{snapshotProvider:(input,version)=>provider(input,version,
    {mode:input.diagnosisCase.caseId===a.input.diagnosisCase.caseId?'early':'blocked',focus:['units_sold'],paired:false},
    'local').tools});
  const launch=(x:any,key:string)=>call('/api/runs',x.input,{'X-Run-Policy':'reuse','Idempotency-Key':key,'X-Input-Version':versionOf(x.input)});
  const [first,second,copy,join]=await Promise.all([launch(a,'first'),launch(b,'second'),launch(a,'first'),launch(a,'join')]);
  const url=first.data.statusUrl;
  for(const row of [first,copy,join]){
    assert.equal(row.data.statusUrl,url);
    assert.ok(!('readTrail'in row.data));
  }
  const good=await finished(url),bad=await finished(second.data.statusUrl);
  assert.equal(good.status,'completed');assert.equal(bad.failureCode,'inconsistent');
  const initial=(r:any)=>r.readTrail.entries.map((e:any)=>[e.metric,e.route,e.state]);
  assert.deepEqual(initial(good).slice(0,3),[
    ['units_sold','index','mismatch'],['visitors','index','verified'],['units_sold','scan','verified']]);
  assert.equal(good.readTrail.entries.length,good.progress.reads);
  assert.ok(good.readTrail.entries.every((x:any)=>Number.isSafeInteger(x.us)&&x.us>=0));
  assert.deepEqual(initial(bad),[['units_sold','index','mismatch'],['visitors','index','verified'],['units_sold',null,'approval']]);
  assert.match(bad.error,/数据源|读取路径/);
  assert.ok(!bad.report&&!bad.dashboard);
  for(const value of [good.report,(await call(url+'/report')).data,(await call('/api/runs')).data,
    (await call('/api/operations')).data,(await call('/api/runs/receipt',{intentVersion:versionOf(a.input)},{'Idempotency-Key':'first'})).data]){
    assert.ok(!JSON.stringify(value).includes('readTrail'));
  }
  assert.deepEqual((await call(url)).data.readTrail,good.readTrail);
});

test('R395/R397: asynchronous cancellation freezes the visible terminal record before a slow provider returns',async t=>{
  const gate=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
  t.after(()=>gate.resolve());
  const api=await start(t,{snapshotProvider(data,version){
    const tools=createSnapshotReadTools(data,version),a=tools.routing!.routes[0]!.adapter;
    const read=a.queryMetric;
    a.queryMetric=(m,signal)=>{
      if(m!=='units_sold')return read(m,signal);
      started.resolve();return gate.promise.then(()=>read(m));
    };
    return tools;
  }});
  const url=(await api.submit('slow')).data.statusUrl;
  await started.promise;
  const active=(await api.call(url)).data;
  assert.equal(active.readTrail.entries[0].state,'running');
  assert.equal(active.readTrail.entries[1].state,'verified');
  assert.equal((await api.call(url+'/cancel',{})).status,200);
  const stopped=await api.finished(url);
  assert.equal(stopped.status,'cancelled');
  assert.equal(stopped.readTrail.entries[0].state,'unfinished');
  assert.equal(stopped.readTrail.entries[0].us,null);
  gate.resolve();
  for(let n=0;n<100&&(await api.call('/api/operations')).data.adapters.active;n++)await wait(5);
  assert.equal((await api.call('/api/operations')).data.adapters.active,0);
  assert.deepEqual((await api.call(url)).data.readTrail,stopped.readTrail);
});

test('R394: a failed call and switched fallback reveal no original error or adapter labels',async t=>{
  const api=await start(t,{snapshotProvider(input,v){
    const tools=createSnapshotReadTools(input,v);
    const r=tools.routing!.routes[0]!;
    r.id='private-name';const read=r.adapter.queryMetric;
    r.adapter.queryMetric=m=>{if(m==='visitors')throw Error('private-error');return read(m)};
    return tools;
  }});
  const r=await api.finished((await api.submit('fail-safe')).data.statusUrl);
  assert.equal(r.status,'completed');
  assert.deepEqual(r.readTrail.entries.filter((e:any)=>e.metric==='visitors').map((e:any)=>e.state),['error','verified']);
  assert.doesNotMatch(JSON.stringify(r.readTrail),/private|\.json|skuId|runId|storeId|source|value/i);
});
