import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {register,plan,modes,slots,type Mode} from './chain/plan.ts';
import {blank,digest} from './chain/check.ts';
import {compareBudgets,runBudget,type Pair} from './chain/run.ts';
import {saveOnce} from './market-study.ts';

const root=new URL('../',import.meta.url);
const output=new URL('eval/results/chain-study.json',root);
const titles={u:'销量',v:'访客',o:'支付订单',s:'库存',p:'价格',m:'促销'};
type Done=Pair['local'];
type Trial=Awaited<ReturnType<typeof runBudget>>;

function routeSteps(x:Done){
  return x.path.split(' ').map(key=>{
    assert.match(key,/^[is][uvosmp]!?$/);
    return titles[key[1] as keyof typeof titles]+' · '+(key[0]==='i'?'索引':'扫描')+' · '+(key.endsWith('!')?'核对不符':'通过');
  });
}
function validate(x:Done,failed:boolean){
  assert.equal(x.status,failed?'failed':'completed');
  assert.deepEqual([x.tasks,x.completed,x.failed],[1,Number(!failed),Number(failed)]);
  assert.equal(x.index+x.scan,x.reads);
  assert.equal(x.work,29*x.index+169*x.scan);
  assert.equal(routeSteps(x).length,x.reads);
  const reads=x.path.split(' ');
  assert.equal(reads.filter(t=>t.startsWith('s')).length,x.scan);
  assert.equal(reads.filter(t=>t.endsWith('!')).length,x.rejected);
  if(failed)assert.equal(x.business,undefined);
  else assert.ok(x.business&&x.answers&&x.context);
}
function totals(rows:Done[]){
  const result={...blank(),work:0};
  for(const x of rows)for(const k of Object.keys(result) as (keyof typeof result)[])result[k]+=x[k];
  return result;
}
function comparison(rows:Pair[]){
  const result={cells:0,local:{reads:0,work:0},restart:{reads:0,work:0},fewer:0,tied:0,more:0};
  for(const {local,restart} of rows)if(restart){
    result.cells++;
    for(const k of ['reads','work'] as const){
      result.local[k]+=local[k];
      result.restart[k]+=restart[0][k]+restart[1][k];
    }
    const delta=restart[0].reads+restart[1].reads-local.reads;
    result[delta>0?'fewer':delta===0?'tied':'more']++;
  }
  return result;
}
export function tally(rows:Pair[]){
  const seen=new Set<string>();
  for(const {id,mode,local,restart} of rows){
    assert.ok(modes.includes(mode));
    const key=JSON.stringify([id,mode]);
    assert.ok(!seen.has(key));seen.add(key);
    assert.equal(restart?.length??0,['together','early','late'].includes(mode)?2:0);
    validate(local,mode==='blocked'||mode==='exhausted');
    if(restart){
      const [first,second]=restart;
      validate(first,true);validate(second,false);
      for(const k of ['business','answers','context','decision','accepted','joint','citations','tokens'] as const)
        assert.deepEqual(local[k],second[k],k);
    }
  }
  const modeSummary=(mode:Mode)=>{
    const group=rows.filter(r=>r.mode===mode);
    return {cells:group.length,local:totals(group.map(r=>r.local)),paired:comparison(group)};
  };
  return {paired:comparison(rows),local:totals(rows.map(r=>r.local)),
    all:totals(rows.flatMap(r=>[r.local,...r.restart??[]])),
    byMode:Object.fromEntries(modes.map(m=>[m,modeSummary(m)]))};
}

export function rowsForDemo(rows:Pair[]){
  const id=rows[0]?.id;
  return (['early','blocked'] as const).map(mode=>{
    const row=rows.find(x=>x.id===id&&x.mode===mode)!;
    const {local:x,restart}=row;
    validate(x,mode==='blocked');
    assert.equal(x.blocked,Number(mode==='blocked'));
    return {mode,steps:routeSteps(x),
      outcome:mode==='blocked'?'备用路径需审批，未执行。报告已隔离，追问不可用。':
        '重新读取异常指标后已发布，三类追问和从头重提的结果一致。',
      reads:x.reads,...(restart?{restartReads:restart[0].reads+restart[1].reads,citations:x.citations}:{})};
  });
}
export function checkSaved(saved:unknown,actual:unknown){
  // Compare compact digests first so a mismatch will not print the entire evidence set.
  assert.equal(digest(actual),digest(saved),'The controlled request replay changed');
  assert.deepEqual(actual,saved);
}
async function inputs(){
  const paths=['scripts/chain-study.ts','scripts/chain/check.ts','scripts/chain/run.ts','scripts/chain/plan.ts',
    'scripts/market/generate.ts','scripts/market/judge.ts','scripts/market/methods.ts','scripts/market-study.ts',
    'test/chain.test.ts','test/chain-study.test.ts','e2e/chain.test.ts','specs/002-operator-reliability/chain.md',
    'specs/002-operator-reliability/attempt-review.md','package-lock.json','eval/results/market-http.json'];
  const files=Object.fromEntries(await Promise.all(paths.map(async name=>
    [name,hash('sha256',await readFile(new URL(name,root)))])));
  return {runtime:(await sourceSnapshot()).sourceSha256,files};
}

async function measure(){
  const source=await inputs();
  const cases=await register();
  const expected=cases.flatMap(r=>plan(r).map(c=>[r.input.diagnosisCase.caseId,c.mode]));
  assert.equal(expected.length,306);
  const trials:Trial[]=[];
  for(const budget of slots){
    const trial=await runBudget(budget,cases);
    assert.deepEqual(trial.rows.map(r=>[r.id,r.mode]),expected);
    const sum=tally(trial.rows);
    assert.equal(sum.paired.cells,115);
    const {work,...counts}=sum.all;
    assert.deepEqual(counts,trial.counts);
    assert.equal(counts.tasks,536);assert.equal(counts.failed,191);
    trials.push(trial);
    console.log('Budget',budget,'tasks',counts.tasks,'reads',counts.reads,'work',work);
  }
  const outcomes=compareBudgets(trials);
  const perSlot=trials.map(t=>tally(t.rows));
  for(const summary of perSlot)assert.deepEqual(summary,perSlot[0]);
  assert.deepEqual(await inputs(),source);
  const results={tasks:trials.reduce((n,t)=>n+t.counts.tasks,0),perBudget:perSlot[0],outcomes};
  return {format:'agent-request-paths-1',source,results,demo:rowsForDemo(trials[1]!.rows),
    rowsDigest:digest(trials),trials};
}
async function main(){
  const mode=process.argv[2];
  assert.ok(process.argv.length===3&&['--record','--check','--demo'].includes(mode!));
  if(mode==='--demo'){
    const samples=await register();
    const data=await runBudget(32,samples.slice(0,1));
    tally(data.rows);
    console.log('本地合成商品 · 32 Token 正文 · 实际 HTTP 任务');
    for(const row of rowsForDemo(data.rows)){
      console.log('\n'+(row.mode==='early'?'销量批次不一致，允许扫描':'相同问题，备用路径需审批'));
      for(const [i,line] of row.steps.entries())console.log(i+1,line);
      console.log(row.outcome,'实际读取',row.reads,'次');
      if('restartReads' in row)console.log('从头重提合计读取',row.restartReads,'次。三问引用数',row.citations);
    }
    return;
  }
  const data=await measure();
  if(mode==='--record')await saveOnce(output,data);
  else checkSaved(JSON.parse(await readFile(output,'utf8')),data);
  console.log(mode,data.results.tasks,data.results.perBudget!.paired,data.rowsDigest);
}
if(import.meta.main)await main();
