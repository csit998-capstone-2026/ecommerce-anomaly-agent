import { readFile,writeFile } from 'node:fs/promises';
import { hash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { executeTaskGraph } from '../src/agent/task-executor.ts';

export const studyMethods=['batch','refill','fifo','critical'] as const;
type Method=typeof studyMethods[number];
const shapes=['current','chain','equal','parallel','bottleneck','wide','mispriced','retry'] as const;
type Shape=typeof shapes[number];
type NodeSpec={id:string;parents:string[];ms:number;cost:number;severity:number};
type Setup={id:string;profile:number;scenario:Shape;cap:number;order:Method[];graph:NodeSpec[]};
type Result={method:Method;value:number;calls:number;peak:number;ms:number};
type Row={id:string;runs:Result[]};

function shape(scenario:Shape, profile:number):NodeSpec[]{
  const small=4+profile%4, medium=11+(profile*5)%6, large=27+(profile*11)%16;
  const graph:NodeSpec[]=[];
  function add(id:string,parents:string[],ms:number,severity:number) {
    if(scenario==='equal')ms=small;
    const cost=scenario==='mispriced'? Math.max(1,large-ms+2):ms;
    graph.push({id,parents,ms,cost,severity});
  }
  add('sales',[],small,1);
  add('visitors',scenario==='chain'?['sales']:[],large,.7);
  if(scenario==='chain'||scenario==='current'){
    add('rank',['sales','visitors'],small,.8);
    add('verify',['rank'],small,.8);
  }else{
    add('summary',['sales'],medium,.8);
    add('reconcile',['summary'],medium,.7);
    if(scenario!=='parallel'){
      add('stock',[],medium,.85);
      add('source',['stock'],small,.8);
    }
    if(['wide','mispriced','retry'].includes(scenario)){
      add('price',[],large,.4);
      add('offers',['price'],large,.4);
    }
    add('verify',graph.map(x=>x.id),small,.9);
  }
  return graph;
}

export function studyPlan():Setup[]{
  const cases:Setup[]=[];
  for(let profile=0;profile<32;profile++)for(const [s,scenario] of shapes.entries())for(let cap=1;cap<=3;cap++){
    const offset=(profile+s+cap)%4;
    const order=studyMethods.map((_,i)=>studyMethods[(i+offset)%4]!);
    cases.push({id:[profile,scenario,cap].join('-'),profile,scenario,cap,order,graph:shape(scenario,profile)});
  }
  return cases;
}

export async function runStudyCell(setup:Setup,method:Method,scale=1):Promise<Result>{
  let active=0,peak=0,calls=0,failed=false;
  const tasks=setup.graph.map((s,index)=>({
    id:s.id,dependsOn:s.parents,anomalySeverity:s.severity,estimatedCost:s.cost,
    async run(receipts:ReadonlyMap<string,unknown>) {
      active++;calls++;peak=Math.max(peak,active);
      try{
        assert.ok(s.parents.every(id=>receipts.has(id)));
        if(scale)await wait(s.ms*scale);
        if(setup.scenario==='retry'&&s.id==='stock'&&!failed){
          failed=true;throw Error('controlled temporary failure');
        }
        return s.parents.reduce((v,id)=>v+Number(receipts.get(id)),index+1);
      }finally{active--;}
    }
  }));
  const start=performance.now();
  const result=await executeTaskGraph(tasks,{maxParallel:setup.cap,
    priority:method==='batch'||method==='refill'?'severity':method,dispatch:method==='batch'?'batch':'refill'});
  const elapsed=performance.now()-start;
  assert.equal(calls,tasks.length+Number(setup.scenario==='retry'));
  assert.equal(result.repairRounds,Number(setup.scenario==='retry'));
  assert.ok(peak<=setup.cap);
  assert.equal(active,0);
  return {method,value:Number(result.results.get('verify')),calls,peak,ms:Math.round(elapsed*100)/100};
}

export function checkStudy(rows:Row[]){
  const plan=studyPlan();
  assert.equal(rows.length,plan.length);
  for(const [index,row] of rows.entries()){
    const e=plan[index]!;
    assert.equal(row.id,e.id);
    assert.deepEqual(row.runs.map(r=>r.method),e.order);
    const scores=new Map<string,number>();
    e.graph.forEach((x,i)=>scores.set(x.id,x.parents.reduce((a,id)=>a+scores.get(id)!,i+1)));
    for(const run of row.runs){
      assert.equal(run.value,scores.get('verify'));
      assert.equal(run.calls,e.graph.length+Number(e.scenario==='retry'));
      assert.ok(run.peak>0&&run.peak<=e.cap&&run.ms>0&&Number.isFinite(run.ms));
    }
  }
  function group(selected:Row[]){
    const sums=Object.fromEntries(studyMethods.map(key=>[key,Math.round(100*selected.reduce((n,row)=>
      n+row.runs.find(x=>x.method===key)!.ms,0))/100]));
    const saving=(from:string,to:string)=>Math.round(10000*(1-sums[to]!/sums[from]!))/100;
    return {n:selected.length,...sums,refillSaving:saving('batch','refill'),criticalSaving:saving('refill','critical')};
  }
  const active=rows.filter((_,i)=>plan[i]!.cap>1);
  const byShape=Object.fromEntries(shapes.map(s=>[s,group(rows.filter((_,i)=>plan[i]!.scenario===s&&plan[i]!.cap>1))]));
  const selected=shapes.slice(3);
  const extended=group(rows.filter((_,i)=>plan[i]!.cap>1&&selected.includes(plan[i]!.scenario)));
  return {byShape,serial:group(rows.filter((_,i)=>plan[i]!.cap===1)),allParallel:group(active),extended,
    promoteCritical:extended.criticalSaving>=5&&selected.every(s=>byShape[s]!.criticalSaving> -5)};
}

async function signature(){
  const files=['src/algorithms/scheduler.ts','src/agent/task-executor.ts','scripts/dispatch-study.ts',
    'specs/002-operator-reliability/m1.md'];
  return hash('sha256',Buffer.concat(await Promise.all(files.map(f=>readFile(new URL('../'+f,import.meta.url))))));
}

if(import.meta.main){
  const target=new URL('../eval/results/dispatch-study.json',import.meta.url);
  const source=await signature();
  if(process.argv[2]==='--check'){
    const data=JSON.parse(await readFile(target,'utf8'));
    assert.equal(data.source,source);
    assert.deepEqual(checkStudy(data.rows),data.summary);
    console.log(data.summary);
  }else{
    assert.equal(process.argv[2],undefined);
    const startedAt=new Date().toISOString();
    const rows:Row[]=[];
    for(const setup of studyPlan()){
      const runs:Result[]=[];
      for(const method of setup.order)runs.push(await runStudyCell(setup,method));
      rows.push({id:setup.id,runs});
      if(rows.length%48===0)console.log(new Date().toISOString(),'completed',rows.length);
    }
    const summary=checkStudy(rows);
    assert.equal(source,await signature());
    await writeFile(target,JSON.stringify({scope:'Local executor, controlled timer delays, milliseconds',
      source,node:process.version,startedAt,finishedAt:new Date().toISOString(),summary,rows})+'\n',{flag:'wx'});
    console.log(summary);
  }
}
