import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readPrior,readLater,readMeasured,coverageOf} from '../scripts/recheck/files.js';
const {data}=JSON.parse(readFileSync('examples/saved-round.json','utf8'));
const report=data.rows[1].report;
const text=JSON.stringify(report);
const {storeId,skuId,baselineWindow,anomalyWindow}=report.diagnosisCase;
const expected={store:storeId,sku:skuId,id:report.runId,version:report.inputVersion,
  before:baselineWindow,after:anomalyWindow,outcome:report.outcome};
const header='门店 ID,商品 SKU,日期,成交件数';
const single=(date:string,value:string,store=storeId,sku=skuId)=>[store,sku,date,value].join(',');
const csv=(...lines:string[])=>[header,...lines].join('\r\n');
const head=single('2026-02-15','60'),tail=single('2026-02-17','40');
test('W06: open a previous actual workbench file with and without binding a live task',()=>{
  const r=readPrior(text);
  assert.equal(r.total,420n);assert.equal(r.recent,322n);assert.equal(r.first,'2026-02-15');
  assert.deepEqual(r,readPrior('\ufeff'+text,expected));
  for(const key of Object.keys(expected))assert.throws(()=>readPrior(text,{...expected,[key]:'wrong'}));
  for(const invalid of [null,'',[],data,{diagnosisCase:report.diagnosisCase},data.rows[1]])assert.throws(()=>readPrior(JSON.stringify(invalid)));
  for(const patch of [(r:any)=>r.sourceDeclaration.authenticated=true,(r:any)=>r.synthetic=false,(r:any)=>r.sourceDeclaration.provenance=null,
    (r:any)=>r.queriedMetrics.pop(),(r:any)=>r.trace.pop(),(r:any)=>r.salesSummary.anomalyDays=6,
    (r:any)=>r.observations[0].value=0,(r:any)=>r.observations[0].schemaVersion=0,(r:any)=>delete r.verification]){
    const x=structuredClone(report);patch(x);assert.throws(()=>readPrior(JSON.stringify(x)));
  }
  assert.throws(()=>readPrior('{"runId":"first",'+text.slice(1)),/重复/);
  assert.throws(()=>readPrior(text.replace('"value":60,','"value":60.0000000000000001,')),/整数/);
});
test('W07: explicit IDs, bilingual headers, quoted values, strict per-day integers and overlapping dates',()=>{
  const ref=readPrior(text);
  const fixture=csv(single('2026-02-14','46'),single('2026-02-15','1','不同店'),single('2026-02-16','2',storeId,'保温壶-2'),
    head,tail,single('2026-02-16',''),single('2026-02-18','0'),single('2026-03-01','500'));
  const r=readLater(fixture,ref);
  assert.deepEqual(readLater(fixture.replace(header,'store_id,sku_id,date,units_sold'),ref),r);
  assert.deepEqual(readLater('\ufeff'+fixture.replaceAll(storeId,'"'+storeId+'"'),ref),r);
  assert.equal(r.counts.size,6);
  assert.equal(r.counts.get('2026-02-16'),null);assert.equal(r.counts.get('2026-02-18'),0);
  assert.equal(r.end,'2026-03-01');
  assert.deepEqual(coverageOf(r,'2026-02-15','2026-02-28','2026-02-17'),
    {outside:2,inside:4,blank:1,unsettled:1,others:2,checked:1});
  const odd={...ref,storeId:'有,逗号',skuId:'001'};
  assert.equal(readLater(csv('"有,逗号",001,2026-02-18,0006.00'),odd).counts.get('2026-02-18'),6);
  for(const n of ['60.0000000000000001','9007199254740992','2e1','NaN','-0','5件','0x10','+4'])
    assert.throws(()=>readLater(csv(single('2026-02-15',n)),ref),/整数/);
  for(const value of ['', '45','47'])assert.throws(()=>readLater(csv(single('2026-02-14',value),head),ref),/2026-02-14/);
});
test('W07: mismatched scope, missing ID, duplicated day, invalid dates and mixed header aliases stop the review',()=>{
  const ref=readPrior(text);
  for(const broken of [header,'日期,成交件数\n2026-02-15,12',csv(head,head),csv(head+',bad'),
    csv(head.replace('2026-02-15','2026-02-29')),csv(head.replace(storeId,'')),csv(head.replace(skuId,'SKU')),
    csv(head.replace(storeId,'另一家店')),header+',units_sold\n'+head+',1',csv(single('2026-02-13','46')),
    csv(head.replace('2026-02-15','0000-01-01'))])assert.throws(()=>readLater(broken,ref));
});
test('W07/W09: reject large and corrupt attachments before use, including exact byte limits',async()=>{
  for(const [kind,size] of [['report',16],['csv',1]] as const){
    const cap=size*1024*1024;
    let reads=0;
    const file={size:cap+1,text(){reads++;return 'hi'}};
    await assert.rejects(()=>readMeasured(file,kind),/MiB/);assert.equal(reads,0);
    assert.equal(await readMeasured(new Blob(['a'.repeat(cap)]),kind).then(s=>s.length),cap);
    await assert.rejects(()=>readMeasured(new Blob([new Uint8Array([0xff])]),kind),/UTF-8/);
    await assert.rejects(()=>readMeasured(new Blob(),kind));
  }
  assert.throws(()=>readLater('中'.repeat(351000),readPrior(text)),/MiB/);
});

test('W07: a lookalike title cannot replace the designated item or its sales column',()=>{
  const ref=readPrior(text);
  const body='sto re_id,store_id,sku_id,date,units _sold,units_sold\n'+
    storeId+',另一店,'+skuId+',2026-02-15,700,110\n'+
    '另一店,'+storeId+','+skuId+',2026-02-16,990,46';
  const r=readLater(body,ref);
  assert.deepEqual([...r.counts],[['2026-02-16',46]]);
});

test('W06: preserve an omitted merchant declaration as unknown on an actual workbench export shape',()=>{
  const r=structuredClone(report);
  r.synthetic=null;r.provenance='unverified-user-json';
  r.sourceDeclaration={synthetic:null,provenance:null,authenticated:false};
  assert.equal(readPrior(JSON.stringify(r)).synthetic,null);
  for(const extra of [{synthetic:'false'},{provenance:false},{authenticated:true}]){
    const x={...r,sourceDeclaration:{...r.sourceDeclaration,...extra}};
    assert.throws(()=>readPrior(JSON.stringify(x)));
  }
});
