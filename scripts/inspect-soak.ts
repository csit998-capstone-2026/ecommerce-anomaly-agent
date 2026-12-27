import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {parseUniqueJson} from '../src/runtime/input-format.ts';
import {signature,summarizeSoak} from './operator-soak.ts';
import {checkTiming} from './soak-clock.ts';

// Bind v2 to its original trial and v3 to the current backend. Never open paths supplied by a ledger.
const archived=readFileSync(new URL('../eval/archive/operator-interrupted.ndjson',import.meta.url));
assert.equal(hash('sha256',archived),'307f5f835817d37bad2fb33d579f382442da71217560c95272ff55297acd981b');
const protocol=JSON.parse(archived.subarray(0,archived.indexOf(10)).toString('utf8'));
const modes=['complete','cancel','error','inconsistent','timeout'];
type Wave=Parameters<typeof summarizeSoak>[0][number];
const timestamp=(s:unknown)=>{
  assert.equal(typeof s,'string');
  const n=Date.parse(String(s));
  assert.ok(Number.isSafeInteger(n));
  return n;
};

export function inspectSoak(bytes:Buffer,source?:Awaited<ReturnType<typeof signature>>){
  const end=bytes.lastIndexOf(10);
  assert.ok(end>0&&bytes.length<=32*1024*1024);
  const trailingBytes=bytes.length-end-1;
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,end));
  const [header,...lines]=text.split('\n').map(line=>parseUniqueJson(line));
  assert.ok(lines.length<=10001);
  const guarded=header.format==='998-soak-v3';
  assert.ok(guarded||header.format===protocol.format);
  if(guarded)assert.ok(source);
  assert.deepEqual(header.source,guarded?source:protocol.source);
  for(const field of ['sources','waveSize','expectedKeyRetentionMs']){
    assert.deepEqual(header[field],protocol[field]);
  }
  const {rounds,intervalMs,localTokenizer}=header.options;
  assert.ok(Number.isSafeInteger(rounds)&&rounds>0&&rounds<=10000);
  assert.ok(Number.isSafeInteger(intervalMs)&&intervalMs>=0&&intervalMs<=600000);
  assert.equal(typeof localTokenizer,'boolean');
  const started=timestamp(header.startedAt);
  const foot=lines.length&&Object.hasOwn(lines.at(-1),'complete')?lines.pop():undefined;
  if(foot!==undefined)assert.ok(typeof foot.complete==='boolean'&&!trailingBytes);
  assert.ok(lines.length<=rounds);
  const rows=lines as Wave[];
  const covered=new Set<string>();
  let longGaps=0;
  const early:{wave:number;actualMs:number}[]=[];
  for(const [i,row] of rows.entries()){
    assert.ok(Number.isSafeInteger(row.at)&&Number.isSafeInteger(row.end)&&started<=row.at);
    assert.equal(typeof row.renew,'boolean');
    if(i){
      const gap=row.at-rows[i-1]!.at;
      if(gap+10<intervalMs)early.push({wave:i+1,actualMs:gap});
      if(gap>Math.max(1000,intervalMs*2))longGaps++;
    }
    covered.add((row.source+1)+'/'+row.mode);
  }
  const summary=rows.length?summarizeSoak(rows):null;
  const timing=guarded&&summary?checkTiming(rows,intervalMs):null;
  const uncovered=protocol.sources.flatMap((_:unknown,i:number)=>
    modes.map(m=>(i+1)+'/'+m)).filter((key:string)=>!covered.has(key));
  if(foot){
    assert.ok(timestamp(foot.finishedAt)>=(rows.at(-1)?.end??started));
    if(foot.complete){
      assert.ok(summary&&rows.length===rounds);
      assert.equal(early.length,0);
      assert.equal(foot.rowsHash,hash('sha256',JSON.stringify(rows)));
      assert.deepEqual(foot.summary,summary);
      if(guarded)assert.deepEqual(foot.timing,timing);
      if(summary.elapsedMs>header.expectedKeyRetentionMs+intervalMs+60000)assert.ok(summary.renewals>0);
    }else assert.equal(typeof foot.error,'string');
  }
  return {state:!foot?'unfinished':foot.complete?'closed':'failed',finished:rows.length,planned:rounds,
    intervalMs,trailingBytes,longGaps,early,timing,startedAt:new Date(started).toISOString(),
    lastAt:rows.length?new Date(rows.at(-1)!.end).toISOString():null,summary,uncovered};
}

if(import.meta.main){
  try{
    const path=process.argv[2];
    if(!path)throw Error();
    const r=inspectSoak(readFileSync(path),await signature());
    const label=r.state==='closed'?'已结束，摘要一致':r.state==='failed'?'运行失败':'未结束或已中断';
    console.log(label+' · '+r.finished+' / '+r.planned+' 轮 · 末尾未计 '+r.trailingBytes+' 字节');
    if(r.summary){
      const s=r.summary;
      console.log('实际记录 '+r.startedAt+' 至 '+r.lastAt+' · 最长轮间隔 '+s.maxStartGapMs+' ms · 长间隔 '+r.longGaps+' 次');
      console.log('已覆盖 '+s.cellsCovered+' / '+s.cellsPossible+' 个组合 · '+s.responses+' 次 HTTP 响应 · 跨保护期重放 '+s.renewals+' 次');
      if(r.timing)console.log('单调计时最短间隔 '+(r.timing.minMonotonicGapMs?.toFixed(2)??'待测')+' ms · 额外等待 '+r.timing.rechecks+' 次');
      if(r.early.length)console.log('不满足间隔要求 '+r.early.length+' 次 · '+r.early.slice(0,4).map(x=>'第 '+x.wave+' 轮 '+x.actualMs+' ms').join('、'));
      if(r.uncovered.length)console.log('待覆盖的输入序号与模式 '+r.uncovered.join('、'));
    }
    if(r.state!=='closed'){
      console.log('仅核对已写入的进度，不能用于整体验收。');
      process.exitCode=2;
    }else console.log('正式验收还需用原程序运行 --check 校验源码和完整记录。');
  }catch{
    console.error('账本无法读取、版本不符或记录不一致。请核对文件及其源版本。');
    process.exitCode=1;
  }
}
