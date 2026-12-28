import assert from 'node:assert/strict';
export const methods=['now','turn','fresh','warm'] as const;
export type Method=typeof methods[number];
export type Key={pair:number;block:number;maker:number;receipt:number;first:number;method:Method};
export type Row=Key & {winner:number;statuses:number[];confirm:number[];version:number;attempts:number;busy:number;
  checks:number;reads:number;tasks:number;reuse:boolean[]|null};

export function matrix(short:boolean){
  let seed=182907;
  const next=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
  const all:Key[]=[];
  for(let block=0;block<(short?1:15);block++){
    const group:Key[]=[];
    for(const method of methods)for(const maker of [0,1])for(const receipt of [0,1])for(const first of [0,1])
      group.push({pair:Math.floor(block/3),block,maker,receipt,first,method});
    for(let i=group.length-1;i>0;i--){
      const k=Math.floor((i+1)*next());
      [group[i],group[k]]=[group[k]!,group[i]!];
    }
    all.push(...group);
  }
  return all;
}

// Each comparison flips only the endpoint serving the receipt replay, in a
// separate run within the same crossed design. Report directions explicitly.
export function score(rows:Row[]){
  assert.equal(new Set(rows.map(r=>r.method)).size,1);
  const changed={toA:0,toB:0,same:0};
  const paired=Map.groupBy(rows,x=>[x.block,x.maker,x.first].join('-'));
  for(const sides of paired.values()){
    assert.equal(sides.length,2);
    const a=sides.find(x=>x.receipt===0),b=sides.find(x=>x.receipt===1);
    assert.ok(a&&b);
    changed[b.winner===a.winner?'same':b.winner===0?'toA':'toB']++;
  }
  const wins=(f:(x:Row)=>number)=>rows.filter(x=>x.winner===f(x)).length;
  return {n:rows.length,a:wins(()=>0),maker:wins(x=>x.maker),first:wins(x=>x.first),
    receipt:wins(x=>x.receipt),changed};
}
export function bias(receipt:number,changes:number,others:number[]){
  const bound=receipt<=30&&changes>=30;
  return {bound,sensitive:bound&&others.some(n=>n>=42&&n<=78)};
}
export function review(rows:Row[],short:boolean){
  const expected=matrix(short);
  assert.equal(rows.length,expected.length);
  const totals={attempts:0,busy:0,tasks:0,checks:0,reads:0};
  for(const [i,r] of rows.entries()){
    const {winner,statuses,confirm,version,attempts,busy,checks,reads,tasks,reuse,...key}=r;
    assert.deepEqual(key,expected[i]);
    assert.ok(winner===0||winner===1);
    assert.deepEqual(statuses,winner?[412,201]:[201,412]);
    assert.deepEqual(confirm,[200,404]);assert.equal(version,4);
    assert.deepEqual(reuse,key.method==='warm'?[true,true]:key.method==='fresh'?[false,false]:null);
    assert.equal(tasks,3);assert.equal(reads,18);assert.equal(checks,2);
    assert.ok(Number.isSafeInteger(attempts)&&Number.isSafeInteger(busy)&&busy>=0);
    assert.ok(attempts-busy>=20+(key.method==='warm'?2:0));
    for(const field of Object.keys(totals) as (keyof typeof totals)[])totals[field]+=r[field];
  }
  const table=(slice:Row[])=>Object.fromEntries(methods.map(m=>[m,score(slice.filter(r=>r.method===m))])) as
    Record<Method,ReturnType<typeof score>>;
  const byMethod=table(rows),byPair=[...Map.groupBy(rows,r=>r.pair).values()].map(table);
  const {changed,receipt}=byMethod.now;
  const decision=short?null:bias(receipt,changed.toA+changed.toB,methods.slice(1).map(k=>byMethod[k].receipt));
  return {n:rows.length,totals,byMethod,byPair,decision};
}
