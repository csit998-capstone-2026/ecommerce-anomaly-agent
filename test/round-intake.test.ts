import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as csv from '../web/daily-csv.js';
import * as intake from '../web/intake.js';
import {acceptBusinessInput,buildDatasetValidationSummary} from '../src/runtime/intake.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {storeWeek} from '../scripts/rounds/simulate.ts';
import {scanStore} from '../scripts/rounds/screen.js';
import {chosenTotals,chooseRows,prepareRound,checkSources} from '../scripts/rounds/intake.js';

const origin={source:'内部日报',declared:'true',updated:'2026-02-16T08:00',fetched:'2026-02-16T09:00',partial:false};
const tools={csv,intake};
const sample=await readFile('web/data/multi-product.csv','utf8');
const multi=storeWeek('development',5).mix.text;
const data=scanStore(multi,csv),picks=data.candidates.slice(0,5).map(c=>c.skuId);
function valid(body:string){
  const d=acceptBusinessInput(JSON.parse(body));
  return {...buildDatasetValidationSummary(d),inputVersion:versionOf(d),sourceDeclaration:{authenticated:false}};
}
function options(text=multi,selected=picks,source=origin){
  return {text,scan:scanStore(text,csv),source,selected,method:'volume'};
}
test('S04 S25: selection order and exact aggregate are independent of a view filter',()=>{
  const ids=[data.candidates.at(-1).skuId,data.candidates[0].skuId];
  assert.deepEqual(chooseRows(data,ids,'volume').map(x=>x.skuId),[...ids].reverse());
  const check=chosenTotals(data,ids);
  assert.equal(check.n,2);
  assert.equal(check.selected,BigInt(data.candidates[0].delta+data.candidates.at(-1).delta));
  assert.equal(check.missed,BigInt(data.candidates[1].delta-data.candidates.at(-1).delta));
  for(const bad of [[ids[0],ids[0]],['ghost'],[],data.candidates.slice(0,6).map(x=>x.skuId)])
    assert.throws(()=>chooseRows(data,bad,'volume'));
  assert.throws(()=>chooseRows(data,ids,'unknown'));
  const x=Number.MAX_SAFE_INTEGER,wide={candidates:[{skuId:'A',delta:x},{skuId:'B',delta:x-2},{skuId:'C',delta:x-3}]};
  const s=chosenTotals(wide,['A','C']);
  assert.equal(s.missed,1n);assert.equal(s.selected,2n*BigInt(x)-3n);
});
test('S05 S26: source, scope and timestamps checked before any request, partial columns need explicit consent',async()=>{
  const cfg=options();
  const check=checkSources(cfg.scan,origin,intake);
  assert.equal(check.sourceName,'内部日报');assert.equal(check.synthetic,true);
  assert.equal(check.sourceUpdatedAt,new Date(origin.updated).toISOString());
  const request=()=>assert.fail('unexpected preflight');
  for(const patch of [{source:''},{source:'\t  '},{updated:''},{fetched:''},{updated:'2040-12-31T10:10'},
    {updated:'2018-01-01T11:55'},{updated:'2026-02-30T02:00'},{declared:'anything'},{updated:'2026-02-16T09:05'}])
    await assert.rejects(prepareRound({...cfg,source:{...origin,...patch}},{...tools,request}));
  const few=multi.trim().split('\n').map(line=>line.split(',').slice(0,4).join(',')).join('\n');
  await assert.rejects(prepareRound(options(few),{...tools,request}),/缺列/);
  const partial=await prepareRound(options(few,picks,{...origin,partial:true,declared:''}),
    {...tools,request:async (_:string,x:any)=>valid(x.body)});
  for(const row of partial){
    assert.equal(row.phase,'ready');assert.equal(row.gaps.length,5);
    assert.equal(JSON.parse(row.body).synthetic,undefined);
  }
  const wrong=options();
  wrong.scan.candidates[0].delta++;
  await assert.rejects(prepareRound(wrong,{...tools,request}),/变动|不一致/);
});
test('S06 S26 S27: two workers, unselected products never submitted, immutable source and one-product version parity',async()=>{
  const cfg=options(),bodies:string[]=[];
  let active=0,peak=0;
  const request=async(path:string,x:any)=>{
    assert.equal(path,'/api/datasets/validate');assert.equal(x.method,'POST');
    active++;peak=Math.max(peak,active);bodies.push(x.body);
    await new Promise(resolve=>setTimeout(resolve,4));active--;
    return valid(x.body);
  };
  const pending=prepareRound(cfg,{...tools,request});
  cfg.source={...origin,source:'不应替换'};cfg.selected=[];cfg.text='late';
  const result=await pending;assert.equal(peak,2);assert.equal(active,0);
  assert.equal(result.length,5);assert.equal(bodies.length,5);
  for(const [i,row] of result.entries()){
    const d=JSON.parse(row.body),scope={skuId:picks[i],storeId:data.storeId};
    assert.ok(d.observations.every((v:any)=>v.skuId===picks[i]));
    assert.equal(d.observations.length,84);
    assert.equal(row.phase,'ready');assert.deepEqual(row.gaps,[]);assert.equal(d.provenance,'内部日报');
    const caseId=await csv.dailyCaseId(multi,scope.storeId,scope.skuId,scope,null);
    const expected=csv.buildDatasetFromDailyCsv({csvText:multi,scope,...scope,caseId,...data.windows,
      ...checkSources(data,origin,intake),provenance:origin.source});
    assert.deepEqual(d,expected);assert.equal(row.version,await intake.browserVersion(expected));
  }
  const second=await prepareRound({...options(),method:'stable'},{...tools,request});
  for(const r of second)assert.equal(r.version,result.find(e=>e.skuId===r.skuId)?.version);
});
test('S27: mismatched confirmations and per-item preflight failures never qualify a sibling by accident',async()=>{
  const base=scanStore(sample,csv);
  const raw=options(sample,base.candidates.map(x=>x.skuId));
  for(const mutate of [
    (x:any)=>x.inputVersion='b'.repeat(64),(x:any)=>x.scope.skuId='different',
    (x:any)=>x.scope.anomalyWindow.start='2025-02-01',(x:any)=>x.readiness.level='incomparable',
    (x:any)=>x.metrics.pop(),(x:any)=>x.metrics[0].anomaly.usableDays=4,
    (x:any)=>x.conflicts.count++,(x:any)=>x.metrics[0].baseline.conflictDays++,
    (x:any)=>x.observationCount++,(x:any)=>x.metrics[0].stale++,
    (x:any)=>x.metrics[0].missing++,(x:any)=>{throw Error('断线')}
  ]){
    const rows=await prepareRound(raw,{...tools,request:async (_:string,options:any)=>{
      const q=valid(options.body);
      if(q.scope.skuId===raw.selected[0])mutate(q);
      return q;
    }});
    assert.equal(rows[0].phase,'blocked',String(mutate));
    assert.equal(rows[0].body,undefined);assert.equal(rows[1].phase,'ready');
  }
});
