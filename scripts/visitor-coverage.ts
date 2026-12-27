import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import {matchesTask,publicSnapshot} from '../web/runtime-ui.js';
import {visitorSheet} from '../web/review-sheet.js';
import {versionOf} from '../src/runtime/requests.ts';
import {applicationHash} from './browser-rehearsal.ts';
import {saveOnce} from './market-study.ts';
import {selection,exercise} from './workbench-study.ts';

type Groups=Awaited<ReturnType<typeof selection>>;
type Desk=Awaited<ReturnType<typeof exercise>>;
type Projection=(dashboard:any,level:number)=>any;
const digest=(x:unknown)=>hash('sha256',JSON.stringify(x));
const levels=[25,50,75,100];
const allowed=new Set(['quality','calendar','coverage','not_read','stock_sales','visit_sales','range',
  'baseline','thin','denominator','not_down','no_gap']);
const metrics=['units_sold','visitors','stock_on_hand'];
const total=(rows:any[],key:string)=>rows.reduce((a,r)=>a+r[key],0);
const reasons=(result:any)=>result.status+(result.metric?'/'+result.metric:'');

export function observe(task:any,project:Projection=visitorSheet){
  const {runId,inputVersion,dashboard}=task;
  assert.equal(task.status,'completed');
  assert.ok(matchesTask(runId,task,inputVersion));
  const copy=structuredClone(dashboard);
  const series=levels.map(level=>{
    const result=project(copy,level);
    assert.deepEqual(copy,dashboard);
    const missing=metrics.find(m=>!task.report.queriedMetrics.includes(m));
    if(missing)assert.deepEqual(result,{status:'not_read',metric:missing});
    if(result.status!=='ready'){
      assert.ok(allowed.has(result.status));
      assert.ok(Object.keys(result).every(k=>['status','metric','date','tradingDays','closedDays'].includes(k)));
      if(result.status==='not_read')assert.ok(missing);
      return result;
    }
    assert.equal(result.level,level);
    const {days,history,tradingDays,closedDays,visitors,units,additions,fullGap,estimate,gap}=result;
    const live=days.filter((r:any)=>!r.closed);
    assert.ok(live.length>=3&&units>0&&visitors>0&&fullGap>0&&gap>0);
    assert.deepEqual([days.length,live.length,days.length-live.length,history.length],
      [result.afterDays,tradingDays,closedDays,result.beforeDays]);
    assert.deepEqual([total(live,'visitors'),total(live,'units'),total(live,'delta')],[visitors,units,additions]);
    assert.ok(Number.isFinite(estimate)&&estimate>=0&&additions<=fullGap);
    for(const day of days){
      const baseline=history.filter((r:any)=>r.weekday===day.weekday);
      const target=Math.round(total(baseline,'visitors')/baseline.length);
      assert.equal(target,day.target);
      assert.equal(day.delta,day.closed?0:Math.round(Math.max(0,target-day.visitors)*level/100));
    }
    if(level===100)assert.equal(fullGap,additions);
    return result;
  });
  const full=series.at(-1)!;
  assert.ok(series.every((x,i)=>reasons(x)===reasons(full)&&
    (x.status!=='ready'||!i||x.additions>=series[i-1]!.additions)));
  const ready=full.status==='ready';
  return {version:inputVersion,reason:reasons(full),ready,
    surplus:ready&&full.remaining<0,closed:ready&&full.closedDays>0,reads:task.progress.reads,
    signature:digest([task.report.queriedMetrics,series])};
}
type View=ReturnType<typeof observe>;
function summarize(family:string,entries:View[]){
  const rows=entries.toSorted((a,b)=>a.version<b.version?-1:a.version>b.version?1:0);
  const reasons=new Map<string,number>();
  for(const row of rows)reasons.set(row.reason,(reasons.get(row.reason)??0)+1);
  return {family,tasks:rows.length,checkedViews:2*rows.length,reads:total(rows,'reads'),
    ready:rows.filter(x=>x.ready).length,closed:rows.filter(x=>x.closed).length,
    surplus:rows.filter(x=>x.surplus).length,byReason:Object.fromEntries([...reasons].sort()),
    signature:digest(rows)};
}
export function compareDesk(actual:Desk,approved:Desk){
  assert.deepEqual(actual.totals,approved.totals);
  assert.equal(digest(actual.groups),digest(approved.groups),'Different report, answer, version or call ledger');
}

// Listen to existing completed GETs before and after the paired questions.
// Do not submit additional inputs, ask for hidden observations, or store report contents.
export async function coverage(samples:Groups,transport:typeof fetch=fetch){
  const owners=new Map<string,string>();
  for(const {family,items} of samples)for(const item of items){
    if(typeof item!=='string')owners.set(versionOf(item),family);
  }
  const seen=new Map<string,{family:string;task:string;view:View;views:number}>();
  const desk=await exercise(samples,async(url,init)=>{
    const response=await transport(url,init);
    const path=new URL(String(url)).pathname;
    if(init?.method==='GET'&&/^\/api\/runs\/run-[a-f\d-]+$/.test(path)){
      const task=await response.clone().json();
      if(task.status==='completed'){
        const view=observe(task);
        const family=publicSnapshot(task)?'public':owners.get(view.version);
        assert.ok(family);
        assert.equal(path,'/api/runs/'+task.runId);
        const before=seen.get(view.version);
        if(before){
          assert.deepEqual(before,{family,task:task.runId,view,views:1});
          before.views++;
        }else seen.set(view.version,{family,task:task.runId,view,views:1});
      }
    }
    return response;
  });
  assert.equal(seen.size,desk.totals.runs);
  for(const entry of seen.values())assert.equal(entry.views,2);
  const groups=desk.groups.map(({family,totals})=>{
    const rows=[...seen.values()].filter(t=>t.family===family).map(t=>t.view);
    const summary=summarize(family,rows);
    assert.deepEqual([summary.tasks,summary.reads],[totals.runs,totals.reads]);
    return summary;
  });
  return {desk,groups};
}

const at=(path:string)=>new URL('../'+path,import.meta.url);
const ledger='eval/results/workbench-study.json',output='eval/results/visitor-coverage.json';
async function manifest(){
  const files=['scripts/visitor-coverage.ts','scripts/workbench-study.ts','e2e/visitor-coverage.test.ts',
    'e2e/visitor-recovery.test.ts','eval/results/visitor-plan.json',ledger];
  const sources=await Promise.all(files.map(async f=>[f,hash('sha256',await readFile(at(f)))]));
  return {application:await applicationHash(),sources:Object.fromEntries(sources)};
}
if(import.meta.main){
  const mode=process.argv[2];
  assert.ok(process.argv.length===3&&['--record','--check'].includes(mode!));
  const source=await manifest();
  const prior=JSON.parse(await readFile(at(ledger),'utf8'));
  assert.equal(prior.source.application,source.application);
  assert.equal(prior.source.sources['scripts/workbench-study.ts'],source.sources['scripts/workbench-study.ts']);
  const {desk,groups}=await coverage(await selection());
  compareDesk(desk,prior);
  assert.deepEqual(source,await manifest());
  const release={version:'visitor-coverage-1',source,groups};
  if(mode==='--record')await saveOnce(at(output),release);
  else assert.equal(hash('sha256',await readFile(at(output))),hash('sha256',JSON.stringify(release)+'\n'));
  console.log(mode,digest(release),groups);
}
