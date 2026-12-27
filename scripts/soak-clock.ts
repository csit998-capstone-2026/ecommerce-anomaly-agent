import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';

type Point={at:number;tick:number};
export type Timing=Point&{rechecks:number;end:number;endTick:number;waveMs:number;
  renew:boolean;renewAge:number;renewTickAge:number};
const system={wall:()=>Date.now(),mono:()=>performance.now(),sleep:(ms:number)=>sleep(ms)};

export async function startWave(previous:Point|undefined,intervalMs:number,clock=system){
  for(let attempt=0;attempt<=16;attempt++){
    const at=clock.wall(),tick=clock.mono();
    assert.ok(Number.isSafeInteger(at)&&Number.isFinite(tick)&&tick>=0);
    if(previous){
      const elapsed=tick-previous.tick,wall=at-previous.at;
      if(elapsed<0||wall< -60000)throw Error('Clock went backwards');
      const remaining=Math.ceil(intervalMs-Math.min(wall,elapsed));
      if(remaining>0){
        if(attempt===16)break;
        await clock.sleep(remaining);
        continue;
      }
    }
    return {at,tick,rechecks:Math.max(0,attempt-1)};
  }
  throw Error('Clock did not reach the requested interval');
}

export function mature(probe:Point,current:Point,retentionMs:number){
  return Math.min(current.at-probe.at,current.tick-probe.tick)>=retentionMs+500;
}

export function checkTiming(rows:Timing[],intervalMs:number,retentionMs=600000){
  assert.ok(rows.length&&Number.isSafeInteger(intervalMs)&&intervalMs>=0);
  const wall:number[]=[],monotonic:number[]=[];
  let rechecks=0,longGaps=0;
  for(const [i,row] of rows.entries()){
    const {at,tick,end,endTick,renew,renewTickAge,renewAge,waveMs}=row;
    assert.ok(Number.isSafeInteger(at)&&Number.isSafeInteger(end)&&end>=at);
    assert.ok(Number.isFinite(tick)&&tick>=0&&Number.isFinite(endTick)&&endTick>=tick);
    assert.ok(Number.isInteger(row.rechecks)&&row.rechecks>=0&&row.rechecks<16);
    assert.ok(Number.isFinite(waveMs)&&waveMs>=0&&waveMs<=endTick-tick+1);
    assert.ok(typeof renew==='boolean'&&Number.isFinite(renewTickAge)&&Number.isFinite(renewAge));
    if(renew)assert.ok(Math.min(renewAge,renewTickAge)>=retentionMs+500);
    else assert.ok(renewAge===0&&renewTickAge===0);
    rechecks+=row.rechecks;
    if(!i)continue;
    const last=rows[i-1]!;
    assert.ok(at>=last.end&&tick>=last.endTick);
    const a=at-last.at,m=tick-last.tick;
    assert.ok(a+10>=intervalMs&&m>=intervalMs);
    if(Math.max(a,m)>Math.max(1000,intervalMs*2))longGaps++;
    wall.push(a);monotonic.push(m);
  }
  return {rechecks,longGaps,spanMs:rows.at(-1)!.endTick-rows[0]!.tick,
    minWallGapMs:wall.length?Math.min(...wall):null,
    minMonotonicGapMs:monotonic.length?Math.min(...monotonic):null,
    maxMonotonicGapMs:monotonic.length?Math.max(...monotonic):null};
}
