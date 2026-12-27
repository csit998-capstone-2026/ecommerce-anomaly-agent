import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {confirmationData} from './confirmation.ts';
import {loadAggregates,dataset} from '../eval/uci-replay.ts';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {createJsonReadOnlyTools,validateBusinessDataset} from '../src/data/json-tools.ts';
import {diagnoseWithTools,type DiagnosisReport} from '../src/agent/diagnose.ts';
import {styles,packetBook,renderPacket,readPacket,selectPacket,standaloneBody,type Counter,type Style} from './context-packet.ts';

const budgets=[128,256,512,1024] as const;
const main=512;
const root=new URL('../',import.meta.url);
const checksum=(data:unknown)=>hash('sha256',JSON.stringify(data));
type Choice={tokens:number;mask:number;items:number;refs:number};
type Comparison={body:number;standalone:number|null;renamedChanged:boolean;choices:Choice[]};
type Row={index:number;profile:number;n:number;mask:number;exact:boolean}&Record<Style,Comparison>;
const withStyles=<T>(f:(style:Style)=>T)=>Object.fromEntries(styles.map(s=>[s,f(s)])) as Record<Style,T>;
const both=(mask:number)=>(mask&12)===12;

function renamed(report:DiagnosisReport){
  const map=new Map(report.observations.map((o,i)=>[o.observationId,'q'+(i+1)]));
  return packetBook({...report,
    observations:report.observations.toReversed().map(o=>({...o,observationId:map.get(o.observationId)!})),
    evidence:report.evidence.map(e=>({...e,observationIds:e.observationIds.map(id=>map.get(id)!)}))});
}

export function compareReport(report:DiagnosisReport,index:number,profile:number,tokenize:Counter):Row{
  const book=packetBook(report),variant=renamed(report),cache=new Map<string,number>();
  const count:Counter=text=>{
    const n=cache.get(text)??tokenize(text);
    cache.set(text,n);
    return n;
  };
  function check(booklet:typeof book,body:string,style:Style){
    const items=readPacket(booklet,body);
    let refs=0;
    for(const ref of items){
      const item=booklet.facts.find(f=>f.item.evidenceId===ref.evidenceId)!.item;
      if(style==='pointer')assert.equal(ref.observationIds.length,0);
      else assert.deepEqual(ref.observationIds.toSorted(),item.observationIds.toSorted());
      refs+=ref.observationIds.length;
    }
    return refs;
  }
  const comparison=withStyles<Comparison>(style=>{
    const text=renderPacket(book,style,book.facts,count);
    const changed=renderPacket(variant,style,variant.facts,count);
    const renamedChanged=text!==changed;
    if(style!=='raw')assert.equal(renamedChanged,false);
    check(book,text,style);
    check(variant,changed,style);
    const choices=selectPacket(book,style,budgets,count).map((choice,j)=>{
      if(!choice)return {tokens:0,mask:0,items:0,refs:0};
      const {tokens,mask,items,body}=choice;
      assert.ok(tokens===count(body)&&tokens<=budgets[j]!);
      const refs=check(book,body,style);
      if(style!=='raw')assert.equal(check(variant,body,style),refs);
      return {tokens,mask,items,refs};
    });
    // No call or dictionary for a report with no addressable facts.
    const active=!!book.facts.length;
    return {body:active?count(text):0,renamedChanged,choices,
      standalone:style==='pointer'?null:active?count(standaloneBody(book,text)):0};
  });
  return {index,profile,n:book.facts.length,mask:book.facts.reduce((value,f)=>value|f.role,0),
    exact:book.facts.length<=10,...comparison};
}

export function selectDefault(mixed:{both:number;cost:number;leadLost:number;bothLost:number},ordinal:{both:number;cost:number}){
  return !mixed.bothLost&&!mixed.leadLost&&mixed.both>=ordinal.both&&mixed.cost<ordinal.cost?'mixed':'ordinal';
}
function paired(diffs:number[]){
  return {win:diffs.filter(d=>d>0).length,tie:diffs.filter(d=>d===0).length,loss:diffs.filter(d=>d<0).length};
}

export function packetSummary(rows:Row[]){
  assert.ok(rows.length&&new Set(rows.map(r=>r.index)).size===rows.length);
  const n=(f:(r:Row)=>boolean)=>rows.filter(f).length;
  const sum=(f:(r:Row)=>number)=>rows.reduce((s,r)=>s+f(r),0);
  const full=withStyles(style=>({
    body:sum(r=>r[style].body),
    standalone:style==='pointer'?null:sum(r=>r[style].standalone!),
    renamedChanges:n(r=>r[style].renamedChanged),
    vsOrdinal:paired(rows.map(r=>r.ordinal.body-r[style].body)),
  }));
  const measurements=budgets.map((budget,i)=>{
    const methods=withStyles(style=>{
      const c=(r:Row)=>r[style].choices[i]!;
      const ordinary=(r:Row)=>r.ordinal.choices[i]!;
      const hasLead=(c:Choice)=>!!(c.mask&8);
      for(const row of rows){
        const item=c(row);
        assert.equal(row[style].choices.length,budgets.length);
        assert.ok(Number.isSafeInteger(item.tokens)&&item.tokens>=0&&item.tokens<=budget);
        assert.ok(item.items>=0&&item.items<=row.n&&(!item.items===!item.tokens));
        assert.equal(item.mask&row.mask,item.mask);
      }
      return {
        none:n(r=>!c(r).items),both:n(r=>both(c(r).mask)),lead:n(r=>hasLead(c(r))),
        counter:n(r=>!!(c(r).mask&4)),all:n(r=>r.n>0&&c(r).items===r.n),
        leadLost:n(r=>hasLead(ordinary(r))&&!hasLead(c(r))),
        bothLost:n(r=>both(ordinary(r).mask)&&!both(c(r).mask)),
        bothGained:n(r=>!both(ordinary(r).mask)&&both(c(r).mask)),
        items:sum(r=>c(r).items),refs:sum(r=>c(r).refs),overflows:n(r=>c(r).tokens>budget),
      };
    });
    return {budget,...methods};
  });
  const groups=Map.groupBy(rows,r=>r.profile);
  const diffs=Array.from(groups.values(),group=>group.reduce((s,r)=>s+r.ordinal.body-r.mixed.body,0));
  const mainRow=measurements.find(b=>b.budget===main)!;
  const selected=selectDefault({...mainRow.mixed,cost:full.mixed.body},{...mainRow.ordinal,cost:full.ordinal.body});
  return {reports:rows.length,emptySources:n(r=>r.n===0),eligibleBoth:n(r=>both(r.mask)),exact:n(r=>r.exact),
    profiles:{total:groups.size,...paired(diffs)},full,budgets:measurements,selected};
}

export function stressPackets(count:Counter){
  const numbers=Array.from({length:90},(_,i)=>i+1);
  const groups={
    contiguous:numbers.slice(0,45),
    alternating:numbers.filter(n=>n%2===1),
    fragmented:[...numbers.slice(0,18),...numbers.slice(30,48),...numbers.slice(60,87).filter(n=>n%3===1)],
  };
  return [4,20,64].flatMap(size=>Object.entries(groups).map(([pattern,refs])=>{
    assert.equal(refs.length,45);
    const key={caseId:'fixed',storeId:'lab',skuId:'control'};
    const observations=numbers.map(row=>({...key,metric:'units_sold',source:'lab',
      observationId:hash('sha256','entry-'+row).slice(0,size),
      observedDate:new Date(Date.UTC(2025,0,row)).toISOString().slice(0,10)}));
    const item={caseId:key.caseId,evidenceId:'control',cause:'stockout',polarity:'supports',
      explanation:'编码压力测试',strength:1,quality:1,temporalMatch:1,
      observationIds:refs.map(i=>observations[i-1]!.observationId)};
    const book=packetBook({diagnosisCase:key,observations,evidence:[item],ranking:[],verification:{}} as unknown as DiagnosisReport);
    const bodies=withStyles(style=>renderPacket(book,style,book.facts,count));
    for(const style of styles)assert.equal(readPacket(book,bodies[style])[0]!.observationIds.length,style==='pointer'?0:45);
    return {pattern,size,refs:45,...withStyles(style=>count(bodies[style])),standalone:count(standaloneBody(book,bodies.mixed))};
  }));
}

async function stamp(){
  const inputs=['scripts/packet-study.ts','scripts/context-packet.ts','specs/002-operator-reliability/packet.md',
    'scripts/confirmation.ts','package-lock.json'];
  const files=await Promise.all(inputs.map(async file=>[file,hash('sha256',await readFile(new URL(file,root)))]));
  return {source:(await sourceSnapshot()).sourceSha256,files:Object.fromEntries(files)};
}
export async function runPacketStudy(){
  const source=await stamp(),count=await localTokenizer();
  const {inputs,labels}=confirmationData();
  const demos=await Promise.all(Array.from({length:6},async(_,i)=>validateBusinessDataset(JSON.parse(await readFile(
    new URL('data/mock-v1/files/examples/sample-0'+(i+1)+'.json',root),'utf8')))));
  const known=JSON.parse(await readFile(new URL('eval/results/evidence-study.json',root),'utf8'));
  assert.equal(checksum([...inputs,...demos]),known.inputsHash);
  const {daily,manifest}=await loadAggregates();
  const groups={internal:inputs,demos,public:[...daily].map(([sku,values])=>dataset(sku,values,manifest))};
  assert.deepEqual(Object.values(groups).map(g=>g.length),[288,6,60]);
  const stress=stressPackets(count);
  const results:Record<string,{summary:ReturnType<typeof packetSummary>;rows:Row[];digest:string}>={};
  for(const [name,data] of Object.entries(groups)){
    const rows:Row[]=[];
    for(const [index,input] of data.entries()){
      const report=await diagnoseWithTools(input.diagnosisCase,createJsonReadOnlyTools(input));
      rows.push(compareReport(report,index+1,name==='internal'?labels[index]!.profile:index+1,count));
      if(rows.length%24===0)console.log(name,rows.length);
    }
    const summary=packetSummary(rows);
    if(name==='internal')assert.equal(summary.profiles.total,24);
    results[name]={summary,rows,digest:checksum(rows)};
  }
  assert.deepEqual(await stamp(),source);
  return {protocol:'report-reference-v1',source,primary:main,tokenizer:'cl100k_base',inputDigest:checksum(groups),
    selected:results.internal!.summary.selected,results,stress};
}
if(import.meta.main){
  const flag=process.argv[2];
  assert.ok(flag==='--check'||flag==='--preview'||flag==='--record');
  const file=new URL('eval/results/packet-study.json',root);
  const original=flag==='--check'?JSON.parse(await readFile(file,'utf8')):undefined;
  const result=await runPacketStudy();
  if(original)assert.deepEqual(result,original);
  if(flag==='--record')await writeFile(file,JSON.stringify(result)+'\n',{flag:'wx'});
  console.log(flag,result.selected,result.results.internal!.digest);
}
