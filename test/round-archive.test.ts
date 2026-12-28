import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {hash,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createRunStore} from '../src/runtime/run-store.ts';
import {buildDashboard} from '../src/server.ts';
import {acceptBusinessInput} from '../src/runtime/intake.ts';
import {versionOf} from '../src/runtime/requests.ts';
import * as csv from '../web/daily-csv.js';
import * as intake from '../web/intake.js';
import {checkSources} from '../scripts/rounds/intake.js';
import {practiceRound} from '../scripts/rounds/practice.js';
import {scanStore} from '../scripts/rounds/screen.js';
import {inspectReport} from '../scripts/direction/artifact.js';
import {reviewDirection} from '../scripts/direction/signal.js';
import {reviewWeek} from '../scripts/rounds/week.js';
import {roundFiles} from '../scripts/rounds/archive.js';

const files=roundFiles({inspectReport,reviewDirection,reviewWeek,csv,intake});
async function make(t:TestContext,indices=[0,1,2,4,5],sheet=practiceRound()){
  const store=createRunStore(buildDashboard);
  t.after(()=>store.shutdown(300));
  const {text,source}=sheet,scan=scanStore(text,csv);
  const rows:any[]=[];
  for(const i of indices){
    const {storeId,skuId}=scan.candidates[i],scope={storeId,skuId};
    const caseId=await csv.dailyCaseId(text,storeId,skuId,scope,scan.windows);
    const data=acceptBusinessInput(csv.buildDatasetFromDailyCsv({csvText:text,...scope,scope,caseId,...scan.windows,
      ...checkSources(scan,source,intake),provenance:source.source,selectedDatesOnly:true}));
    const {runId}=store.submit(data,randomUUID(),versionOf(data),'reuse');
    for(let j=0;j<100&&!store.get(runId)?.report;j++)await delay(4);
    const report=JSON.parse(JSON.stringify(store.get(runId)?.report));
    const gaps=[...new Set(data.observations.filter(x=>x.status==='missing').map(x=>x.metric))];
    rows.push({gaps,report});
  }
  return {selected:rows.length,rows};
}

test('S47–52: read all five original reports, distinguish unrequested gaps, recalculate same-weekday impact',async t=>{
  const data=await make(t);
  const saved=await files.encode(data);
  assert.deepEqual(saved,await files.encode(structuredClone(data)));
  const doc=JSON.parse(saved.text);
  assert.deepEqual(Object.keys(doc),['data','sha256']);
  assert.deepEqual(Object.keys(doc.data),['schema','selected','rows']);
  assert.equal(doc.data.schema,'commerce.round.v1');
  assert.equal(doc.sha256,hash('sha256',JSON.stringify(doc.data)));
  assert.equal(saved.checksum,doc.sha256);
  assert.deepEqual(doc.data.rows,data.rows);
  const x=await files.decode(saved.text);
  assert.deepEqual(x,await files.read(new File([saved.text],'file')));
  assert.equal(x.rows.length,x.selected);assert.equal(x.selected,5);
  assert.deepEqual(x.rows.map((r:any)=>r.report),data.rows.map(r=>r.report));
  assert.equal(x.store,'栖木家居（合成）');assert.equal(x.synthetic,true);
  assert.equal(x.total,442n);assert.equal(x.rows[1].before,400);assert.equal(x.rows[1].after,280);
  const d=x.rows[1].days;
  assert.equal(d.length,7);
  assert.deepEqual(d[5],{before:'2026-02-06',after:'2026-02-13',left:160,right:40,delta:0,base:240,changed:true,largest:true});
  assert.ok(d.every((p:any,i:number)=>i===5||!p.changed&&!p.largest));
  assert.equal(x.rows[1].pairs.support,6);
  assert.deepEqual(x.rows[4].gaps,['price']);
  assert.ok(!x.rows[4].report.queriedMetrics.includes('price'));
  assert.equal(x.rows[4].observedMissing,0);
  const part=await files.encode({selected:5,rows:data.rows.slice(0,2)});
  const small=await files.decode(part.text);
  assert.equal(small.selected,5);assert.equal(small.rows.length,2);
  assert.equal(small.total,260n);assert.ok(!part.text.includes('保温壶-02'));
});

test('S49–55: damaged record, ambiguous format, stale checksum and size fail as a unit',async t=>{
  const data=await make(t,[0]);
  const {text}=await files.encode(data);
  for(const raw of ['',text.slice(0,-4),' '+text,text+' ',text.replace(/餐盘/,'菜碟'),text.replace('"selected":1','"selected":1,"selected":1'),
    text.replace('"sha256"','"hash"'),'[null]',1,undefined,JSON.stringify(data),JSON.stringify(data.rows[0].report),'x'.repeat(3145729)])
    await assert.rejects(files.decode(raw));
  for(const bad of [null,{}, {selected:1,rows:[]},{selected:0,rows:data.rows},{selected:6,rows:data.rows},
    {...data,rows:[data.rows[0],data.rows[0]]},{...data,source:'private'}])await assert.rejects(files.encode(bad));
  await assert.rejects(files.read(new File([new Uint8Array([255,254])],'x')));
  await assert.rejects(files.read(new File(['\ufeff'+text],'x')));
  let read=false;
  await assert.rejects(files.read({size:3145729,arrayBuffer(){read=true}}));
  assert.equal(read,false);
});

test('S51–53: hashes alone do not allow one altered item, new scope, source, revision, trace or swapped observation',async t=>{
  const initial=await make(t,[1,4]);
  const {data}=JSON.parse((await files.encode(initial)).text);
  for(const mutation of [
    (r:any)=>r.runId=initial.rows[0].report.runId,(r:any)=>r.inputVersion=initial.rows[0].report.inputVersion,
    (r:any)=>r.inputVersion='q'.repeat(64),(r:any)=>r.diagnosisCase.anomalyWindow.end='2026-02-20',
    (r:any)=>r.diagnosisCase.baselineWindow.start='2026-01-31',
    (r:any)=>r.diagnosisCase.storeId='other',(r:any)=>r.diagnosisCase.skuId='other',
    (r:any)=>r.sourceDeclaration.synthetic=null,(r:any)=>r.sourceDeclaration.authenticated=true,
    (r:any)=>{r.synthetic=false;r.sourceDeclaration.synthetic=false},(r:any)=>r.revision={},
    (r:any)=>r.provenance='other',(r:any)=>r.observations[0].value++,
    (r:any)=>r.observations[2].status='missing',(r:any)=>r.observations.pop(),
    (r:any)=>r.observations[3].schemaVersion=0,(r:any)=>r.observations[23].fetchedAt='2026-03-05T07:10:30.000Z',
    (r:any)=>r.observations[16].sourceUpdatedAt=null,(r:any)=>r.observations[2].unit='orders',
    (r:any)=>r.observations[8].observationId+='X',(r:any)=>r.observations[2].source+='X',
    (r:any)=>r.observations.find((o:any)=>o.metric==='promotion_active').value=2,
    (r:any)=>r.observations.find((o:any)=>o.metric==='visitors').value=0.1,
    (r:any)=>r.salesSummary.baselineDailyAverage+=3,(r:any)=>r.salesSummary.anomalyDailyAverage=2,
    (r:any)=>r.salesSummary.changeRatio=-0.9,(r:any)=>r.queriedMetrics.unshift('price'),
    (r:any)=>r.outcome='normal',(r:any)=>r.evidence[0].observationIds[0]='other',
    (r:any)=>r.trace.find((x:any)=>x.kind==='tool_decision').decision='reject',
    (r:any)=>r.key='private',(r:any)=>r.recommendation='',(r:any)=>r.recommendation=[],
  ]){
    const copy=structuredClone(data);
    mutation(copy.rows[1].report);
    const raw=JSON.stringify({data:copy,sha256:hash('sha256',JSON.stringify(copy))})+'\n';
    await assert.rejects(files.decode(raw),String(mutation));
  }
  for(const gaps of [['units_sold'],['visitors'],['bogus'],['price','price']]){
    const x=structuredClone(initial);x.rows[1].gaps=gaps;
    await assert.rejects(files.encode(x));
  }
});
test('S52 S56: unknown declaration, real zero and missing coverage from a partial export',async t=>{
  const fixture=practiceRound();
  const text=fixture.text.trim().split('\n').map(r=>r.split(',').slice(0,4).join(',')).join('\n');
  const data=await make(t,[1,3],{text,source:{...fixture.source,declared:'',partial:true}});
  const doc=await files.decode((await files.encode(data)).text);
  assert.equal(doc.synthetic,null);
  assert.deepEqual(doc.rows.map((r:any)=>r.report.outcome),['uncertain','uncertain']);
  assert.equal(doc.rows[0].observedMissing,28);assert.equal(doc.rows[0].gaps.length,5);
  assert.equal(doc.rows[1].days.at(-1).right,0);
  data.rows[1].report.observations[20].value=0;
  await assert.rejects(files.encode(data));
});

test('S60 S61: complete six-metric reports must match source and input identity independently of the wrapper',async t=>{
  const initial=await make(t,[1,4]);
  const file=await files.decode((await files.encode(initial)).text);
  assert.deepEqual(file.rows.map((r:any)=>r.full),[false,true]);
  for(const mutate of [
    (r:any)=>r.inputVersion='9'.repeat(64),
    (r:any)=>r.observations.find((x:any)=>x.metric==='price').value++,
    (r:any)=>{for(const x of r.observations)x.fetchedAt='2026-02-20T01:00:00.000Z'}
  ]){
    const row=structuredClone(initial.rows[1]);
    mutate(row.report);
    await assert.rejects(files.encode({selected:1,rows:[row]}));
  }
});

test('S61–64: reconcile archived scope to the same CSV, catch even an unqueried price change, allow unaffected products',async t=>{
  const initial=await make(t,[0,1,2,4,5]);
  const file=await files.decode((await files.encode(initial)).text);
  const source=practiceRound().text;
  const check=async(text:string)=>files.compare(file,new File([text],'original'));
  const match=Array(5).fill('same');
  assert.deepEqual(await check(source),match);
  const [header,...rows]=source.trim().split('\n');
  assert.deepEqual(await check([header,...rows.slice().reverse()].join('\n')),match);
  assert.deepEqual(await check([header,...rows,rows[0]!.replace('2026-02-01','2026-01-10')].join('\n')),match);
  const price=(name:string,amount:number)=>[header,...rows.map(line=>{
    const cells=line.split(',');if(cells[1]===name&&cells[2]==='2026-02-06')cells[7]=String(amount);return cells.join(',');
  })].join('\n');
  assert.deepEqual(await check(price('汤碗-07',123)),match);
  assert.deepEqual(await check(price('晨光杯-01',50)),['same','different','same','same','same']);
  assert.deepEqual(await check(source.replaceAll('餐盘-03','另外的商品')),['unavailable',...match.slice(1)]);
  assert.deepEqual(await check(source.replace(/栖木家居[^\n]*晨光杯-01,2026-02-02[^\n]*\n/,'')),['same','unavailable','same','same','same']);
  const twice=await check(source+rows[0]+'\n');
  assert.ok(twice.includes('unavailable')&&!twice.includes('different'));
  const another={...file,rows:[structuredClone(file.rows[0])]};
  another.rows[0].report.observations[0].value++;
  assert.deepEqual(await files.compare(another,new File([source],'good')),['different']);
  another.rows[0]=structuredClone(file.rows[0]);
  another.rows[0].gaps=['price'];
  assert.deepEqual(await files.compare(another,new File([source],'good')),['different']);
  await assert.rejects(files.compare(file,new File(['a'.repeat(1048577)],'too-big')));
  await assert.rejects(files.compare(file,new File([new Uint8Array([255,252])],'bad')));
});

test('S68–71: pair cells by date and metric even when every observation ID differs; avoid invented unqueried changes',async t=>{
  const original=practiceRound();
  const data=await make(t,[1,2,4,5]);
  const doc=await files.decode((await files.encode(data)).text);
  const compare=async(text:string)=>files.inspectSheet(doc,new File([text],'original.csv'));
  const change=(sku:string,date:string,index:number,value:string,text=original.text)=>text.split('\n').map(line=>{
    const cells=line.split(',');
    if(cells[1]===sku&&cells[2]===date)cells[index]=value;
    return cells.join(',');
  }).join('\n');
  const cups=change('晨光杯-01','2026-02-06',7,'41');
  const tea=change('茶壶-05','2026-02-04',7,'197',change('茶壶-05','2026-02-11',8,'',
    change('酱碟-06','2026-02-10',7,'0',cups)));
  const a=await compare(tea);
  assert.deepEqual(a.map((r:any)=>r.status),['different','same','different','different']);
  assert.deepEqual(a[0],{status:'different',cells:[],gaps:[]});
  assert.deepEqual(a[2].cells,[
    {metric:'price',date:'2026-02-04',old:188,now:197},
    {metric:'promotion_active',date:'2026-02-11',old:0,now:null}
  ]);
  assert.deepEqual(a[2].gaps,['promotion_active']);
  assert.deepEqual(a[3],{status:'different',cells:[],gaps:['price']});
  assert.equal(JSON.stringify(a).includes('41'),false);
  const both=await compare(change('晨光杯-01','2026-02-07',3,'0',cups));
  assert.deepEqual(both[0].cells,[{metric:'units_sold',date:'2026-02-07',old:40,now:0}]);
  const partial=await compare(cups.replaceAll('保温壶-02','保温壶-XX'));
  assert.deepEqual(partial[1],{status:'unavailable',cells:[],gaps:[]});
  const missing=await compare(change('晨光杯-01','2026-02-01',5,''));
  assert.equal(missing[0].cells[0].now,null);
  assert.deepEqual(missing[0].gaps,['visitors']);
  const unchanged=await compare(original.text.replace('商品SKU','商品 sku').replaceAll('晨光杯-01',' 晨光杯-01 '));
  assert.ok(unchanged.every((r:any)=>r.status==='same'));
});
