import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {pairedBootstrapDifferences} from '../eval/modules-4-5.ts';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {choose,methods,type Method,type Offer} from './grouped-routing.ts';

const seed=20261227;
export const conditions=['known','independent','partial','merged','missing','wrong','estimates','withdrawn'] as const;
type Condition=typeof conditions[number];
type Truth={p:number;group:string;ok:boolean};
export type Event={condition:Condition;profile:number;index:number;budget:number;paths:Offer[];
  mixture:number;truth:Truth[];revoked?:string};
const r9=(x:number)=>Math.round(x*1e9)/1e9;
const mean=(a:number[])=>a.reduce((sum,n)=>sum+n,0)/a.length;
const checksum=(data:unknown)=>hash('sha256',JSON.stringify(data));

export function draws(size=96){
  let state=seed;
  function random(){
    state^=state<<13;state^=state>>>17;state^=state<<5;
    return (state>>>0)/4294967296;
  }
  const events:Event[]=[];
  const bounds=[[1,3,450000,790000],[3,5,760000,940000],[5,8,890000,985000],[8,12,960000,999000]] as const;
  const routes=['a','b','c','d'];
  const solos='0123';
  for(let profile=0;profile<size;profile++){
    const family=['0000','0012','0101','0001'][profile%4]!;
    const base=bounds.map(([c,d,a,b],k)=>({id:routes[k]!,cost:c+Math.floor(random()*(1+d-c)),
      p:(a+Math.floor(random()*(b-a)))/1e6}));
    const budget=8+Math.floor(random()*9);
    for(let index=0;index<48;index++){
      // No method is consulted while assigning potential outcomes.
      const mode=random(),individual=routes.map(random),shock=routes.map(random);
      for(const condition of conditions){
        const mixture=condition==='partial'?.5:1;
        const actual=condition==='independent'||condition==='merged'?solos:family;
        const declared=condition==='merged'?family:condition==='missing'?solos:condition==='wrong'?'0110':actual;
        const paths=base.map((row,k)=>({...row,group:declared[k]!,p:condition==='estimates'?base[3-k]!.p:row.p}));
        const truth=base.map(({p},k)=>{
          const group=actual[k]!;
          return {p,group,ok:(mode<mixture?shock[Number(group)]!:individual[k]!)<p};
        });
        const blocked=condition==='withdrawn'?{revoked:routes[(profile+index)%4]}:{};
        events.push({profile,index,budget,condition,paths,truth,mixture,...blocked});
      }
    }
  }
  return events;
}

/** Precompute the failure branch without disclosing shocks or hidden marginals to either choice. */
function branches(paths:Offer[],budget:number,method:Method,revoked?:string){
  const first=choose(paths,budget,method);
  if(!first)return [];
  const one=paths.find(x=>x.id===first)!;
  const second=choose(paths.filter(x=>x.id!==revoked),budget-one.cost,method,one);
  const ids=second?[first,second]:[first];
  assert.ok(!second||second!==revoked&&first!==second);
  assert.ok(ids.reduce((s,id)=>s+paths.find(o=>o.id===id)!.cost,0)<=budget);
  return ids;
}

export function scoreRequest(row:Event,method:Method){
  const ids=branches(row.paths,row.budget,method,row.revoked);
  const [i,j]=ids.map(id=>row.paths.findIndex(x=>x.id===id));
  if(i===undefined)return {ids,ok:0,reads:0,cost:0,success:0,expected:0};
  const a=row.truth[i]!,price=row.paths[i]!.cost;
  const b=j===undefined?undefined:row.truth[j]!;
  const price2=j===undefined?0:row.paths[j]!.cost;
  const independent=a.p+(1-a.p)*(b?.p??0);
  const success=b&&a.group===b.group?row.mixture*Math.max(a.p,b.p)+(1-row.mixture)*independent:independent;
  return {ids,ok:a.ok||b?.ok?1:0,reads:1+(!a.ok&&b?1:0),cost:price+(a.ok?0:price2),
    success,expected:price+(1-a.p)*price2};
}

export function compareProfiles(reference:number[],candidate:number[],direction:1|-1){
  assert.ok(reference.length>0&&reference.length===candidate.length);
  const delta=candidate.map((v,i)=>direction*r9(v-reference[i]!));
  return {difference:r9(mean(candidate)-mean(reference)),
    interval:pairedBootstrapDifferences(reference,candidate).map(r9),
    win:delta.filter(x=>x>0).length,tie:delta.filter(x=>x===0).length,loss:delta.filter(x=>x<0).length};
}

type MeanPair={success:number;expected:number};
export function assess(independent:MeanPair,reliable:MeanPair,both:MeanPair,identical:boolean){
  return identical&&r9(both.success-independent.success)>=.005&&r9(both.expected-1.25*independent.expected)<=0&&
    r9(both.success-reliable.success)>=-.005&&r9(both.expected-reliable.expected)<=0;
}

function mapMethods<T>(f:(m:Method)=>T){
  return Object.fromEntries(methods.map(m=>[m,f(m)])) as Record<Method,T>;
}

function summarize(rows:Event[]){
  const groups=Map.groupBy(rows,row=>row.profile);
  assert.equal(groups.size,96);
  const table=Array.from(groups,([profile,batch])=>{
    assert.equal(batch.length,48);
    const scores=mapMethods(method=>batch.map(event=>scoreRequest(event,method)));
    if(rows[0]!.condition==='independent'){
      for(const method of ['first','retry','both'] as const)assert.deepEqual(scores[method],scores.independent);
    }
    return {profile,methods:mapMethods(method=>{
      const trials=scores[method];
      const counts=(key:'reads'|'ok'|'cost')=>trials.reduce((s,t)=>s+t[key],0);
      return {success:r9(mean(trials.map(x=>x.success))),expected:r9(mean(trials.map(x=>x.expected))),
        good:counts('ok'),reads:counts('reads'),cost:counts('cost'),
        plans:[...new Set(trials.map(x=>x.ids.join('>')))].sort(),digest:checksum(trials)};
    })};
  });
  const values=(m:Method,key:'success'|'expected'|'good'|'reads'|'cost')=>table.map(g=>g.methods[m][key]);
  const metrics=mapMethods(method=>{
    const sum=(key:'good'|'reads'|'cost')=>values(method,key).reduce((s,x)=>s+x,0);
    return {success:r9(mean(values(method,'success'))),expected:r9(mean(values(method,'expected'))),
      good:sum('good'),reads:sum('reads'),cost:sum('cost'),rate:r9(sum('good')/rows.length),meanCost:r9(sum('cost')/rows.length)};
  });
  const paired=mapMethods(m=>({
    success:compareProfiles(values(m,'success'),values('both','success'),1),
    cost:compareProfiles(values(m,'expected'),values('both','expected'),-1),
    observed:compareProfiles(values(m,'good').map(x=>x/48),values('both','good').map(x=>x/48),1),
    spend:compareProfiles(values(m,'cost').map(x=>x/48),values('both','cost').map(x=>x/48),-1),
  }));
  return {n:rows.length,metrics,paired,table};
}

const root=new URL('../',import.meta.url);
async function stamp(){
  const names=['scripts/grouped-routing.ts','scripts/paired-routing-study.ts','specs/002-operator-reliability/paired-routing.md',
    'test/grouped-routing.test.ts','test/paired-routing-study.test.ts','e2e/grouped-routing.test.ts','package-lock.json'];
  const files=await Promise.all(names.map(async name=>[name,hash('sha256',await readFile(new URL(name,root)))]));
  return {source:(await sourceSnapshot()).sourceSha256,files:Object.fromEntries(files)};
}
export async function compareRouting(){
  const source=await stamp();
  const rows=draws();
  const data=Map.groupBy(rows,row=>row.condition);
  assert.equal(rows.length,96*48*8);
  const results=Object.fromEntries(conditions.map(c=>[c,summarize(data.get(c)!)])) as Record<Condition,ReturnType<typeof summarize>>;
  const {independent,reliable,both}=results.known.metrics;
  // Per-request identity on independent paths has already been checked by summarize().
  const identical=results.independent.table.every(t=>t.methods.independent.digest===t.methods.both.digest);
  const passed=assess(independent,reliable,both,identical);
  assert.deepEqual(await stamp(),source);
  return {protocol:'paired-routing-v1',seed,source,inputDigest:checksum(rows),primary:'known',identical,passed,
    definition:'Simulation only. Success and expected cost use the hidden generating distribution. Rates and meanCost use realized attempts. Paired differences are both minus comparator. Lower costs win. No deployment decision.',results};
}
if(import.meta.main){
  const [mode,...extra]=process.argv.slice(2);
  assert.ok((mode==='--record'||mode==='--check')&&!extra.length);
  const destination=new URL('eval/results/paired-routing-study.json',root);
  const report=await compareRouting();
  const content=JSON.stringify(report)+'\n';
  if(mode==='--record')await writeFile(destination,content,{flag:'wx'});
  else assert.ok(content===await readFile(destination,'utf8'),'Routing study did not reproduce');
  console.log(mode,report.passed,checksum(report));
}
