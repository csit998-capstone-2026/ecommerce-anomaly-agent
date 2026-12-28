import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {METRIC_UNITS,type Evidence,type Observation} from '../src/domain/contracts.ts';
import {missingAtOnset} from '../src/algorithms/onset-gap.ts';
import {predatesObservedDay} from '../src/algorithms/daily-observations.ts';

const kinds={
  price:['price'],promotion:['promotion_active'],both:['price','promotion_active'],stockout:['stock_on_hand'],
} as const;
type Kind=keyof typeof kinds;
type Field='price'|'promotion_active'|'stock_on_hand';
const all:Field[]=['price','promotion_active','stock_on_hand'];
const values={price:415,promotion_active:0,stock_on_hand:108,units_sold:60};
const hashOf=(obj:unknown)=>hash('sha256',JSON.stringify(obj));
const root=new URL('../',import.meta.url);
const modes=['absent','missing','stale','error'] as const;

/** The expected set is fixed by the scenario controls. No algorithm output or message is read. */
export function* generateGapCases(){
  for(const kind of Object.keys(kinds) as Kind[]){
    const signals:Field[]=[...kinds[kind]];
    const others=all.filter(m=>!signals.includes(m));
    const cause=kind==='stockout'?'stockout':'price_or_promotion_change';
    for(let mask=0;mask<2**others.length;mask++)for(const fault of modes)
    for(const second of [false,true])for(const shift of [0,1,5]){
      const date=(offset:number)=>new Date(Date.UTC(2024,10,4+shift+offset)).toISOString().slice(0,10);
      const day=date(0),group=[kind,mask,fault,second,day].join('/');
      const expected=signals.slice(second?1:0);
      const obs:Observation[]=[];
      function add(metric:Field|'units_sold',offset:number,state:typeof modes[number]|'ok',value=values[metric],source='daily'){
        if(state==='absent')return;
        const observedDate=date(offset),valid=state==='ok'||state==='stale';
        const id=metric+'-'+offset+'-'+source;
        obs.push({schemaVersion:1,storeId:'store',skuId:'sku',caseId:'gap',metric,unit:METRIC_UNITS[metric],
          observationId:id,observedDate,source,status:state==='stale'?'ok':state,value:valid?value:null,
          sourceUpdatedAt:valid?date(state==='stale'?offset-1:offset)+'T22:30:00Z':null,
          fetchedAt:observedDate+'T23:30:00Z',...(state==='error'?{error:'Source unavailable'}:{})});
        return id;
      }
      const anchor=add('units_sold',0,'ok')!;
      const citations=new Map<Field,string[]>();
      for(const m of all){
        const fired=signals.includes(m);
        const before=add(m,-7,'ok',fired&&m==='promotion_active'?1:values[m])!;
        const after=add(m,2,'ok',fired?(m==='price'?500:0):values[m])!;
        citations.set(m,[before,after,anchor]);
        add(m,0,fired?fault:mask&(1<<others.indexOf(m))?'missing':'ok');
      }
      if(second)add(signals[0]!,0,'ok',values[signals[0]!],'correction');
      const evidence:Evidence[]=signals.map(m=>({cause,observationIds:citations.get(m)!,polarity:'supports',
        caseId:'gap',evidenceId:'ev-'+m,quality:.9,strength:.7,temporalMatch:.5,temporalRole:'uncertain',
        salesDropDay:day,explanation:'Controlled evidence'}));
      for(const reverse of [false,true]){
        const rows=reverse?obs.toReversed():obs;
        const facts=reverse?evidence.toReversed().map(e=>({...e,observationIds:e.observationIds.toReversed()})):evidence;
        yield {kind,cause,day,group,expected,rows,facts,reverse};
      }
    }
  }
}
function errorCounts(){return {exact:0,extra:0,missed:0};}
function init(){return {groups:0,orders:0,causeOnly:errorCounts(),screened:errorCounts(),cited:errorCounts()};}
export function compareGaps(){
  const summary=init();
  const bySignal=Object.fromEntries(Object.keys(kinds).map(k=>[k,init()])) as Record<Kind,ReturnType<typeof init>>;
  const pairs=new Map<string,string>(),inputs:string[]=[];
  for(const row of generateGapCases()){
    const {kind,cause,day,group,rows,facts,expected,reverse}=row;
    const causeOnly:Field[]=cause==='stockout'?['stock_on_hand']:['price','promotion_active'];
    const screened=causeOnly.filter(m=>!rows.some(o=>o.observedDate===day&&o.metric===m&&o.status==='ok'&&
      o.value!==null&&!predatesObservedDay(o)));
    const cited=missingAtOnset(day,cause,facts,rows);
    const output={causeOnly,screened,cited};
    const digest=hashOf(output);
    inputs.push(hashOf(row));
    assert.deepEqual(cited,expected,group);
    if(reverse)assert.equal(pairs.get(group),digest);
    else {assert.ok(!pairs.has(group));pairs.set(group,digest);}
    for(const part of [summary,bySignal[kind]]){
      part.orders++;
      if(reverse)continue;
      part.groups++;
      for(const method of ['causeOnly','screened','cited'] as const){
        const actual=output[method];
        const extra=actual.filter(m=>!expected.includes(m)).length;
        const missed=expected.filter(m=>!actual.includes(m)).length;
        part[method].extra+=extra;
        part[method].missed+=missed;
        if(!extra&&!missed)part[method].exact++;
      }
    }
  }
  assert.equal(summary.groups,336);
  assert.equal(summary.orders,672);
  return {summary,bySignal,inputHash:hashOf(inputs),outputHash:hashOf([...pairs])};
}
async function manifest(){
  const names=['scripts/gap-study.ts','src/algorithms/daily-observations.ts','src/algorithms/onset-gap.ts',
    'src/domain/contracts.ts','specs/002-operator-reliability/onset-gaps.md'];
  return Object.fromEntries(await Promise.all(names.map(async path=>[path,hash('sha256',await readFile(new URL(path,root)))])));
}
if(import.meta.main){
  const flag=process.argv[2];
  assert.ok(flag==='--record'||flag==='--check');
  const file=new URL('eval/results/gap-study.json',root);
  const files=await manifest();
  const data={schema:'event-gap-1',scope:'Controlled signal-to-request extraction only. Each reordering is a repeat.',
    files,...compareGaps()};
  assert.deepEqual(await manifest(),files);
  if(flag==='--record')await writeFile(file,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
  else assert.deepEqual(data,JSON.parse(await readFile(file,'utf8')));
  console.log(flag,hashOf(data),data.summary);
}
