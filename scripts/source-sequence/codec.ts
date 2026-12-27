import assert from 'node:assert/strict';
import {parseUniqueJson} from '../../src/runtime/input-format.ts';
import {sequence,render,type Tape,type Value} from '../value-prompt/format.ts';
import {auditText,readSeries} from '../value-prompt/read.ts';

export type Lane='daily'|'cycle';
type Cell=number|[Value[4],number|null];
type Block=[number,Value[1],number[],string,Cell[]];
const nextDay=86400000;

// A border may end in the middle of the repeated pattern. Only the observed days are decoded.
export function shortest(ids:number[]){
  assert.ok(ids.length>0&&ids.length<=2048);
  const border=new Uint16Array(ids.length);
  for(let i=1;i<ids.length;i++){
    let j=border[i-1]!;
    while(j&&ids[i]!==ids[j])j=border[j-1]!;
    border[i]=j+Number(ids[i]===ids[j]);
  }
  return ids.slice(0,ids.length-border.at(-1)!);
}

export function encode(values:Value[],layout:Lane){
  const blocks:Block[]=[];
  let startNext=0;
  for(const [id,m,source,date,state,n] of values){
    const tail=blocks.at(-1),day=Date.parse(date);
    if(!tail||tail[0]+tail[4].length!==id||tail[1]!==m||day!==startNext)
      blocks.push([id,m,[],date,[]]);
    const block=blocks.at(-1)!;
    block[2].push(source);
    block[4].push(state==='valid'?n!:[state,n]);
    startNext=day+nextDay;
  }
  if(layout==='cycle')for(const b of blocks)b[2]=shortest(b[2]);
  return blocks;
}

const id=(n:unknown)=>Number.isSafeInteger(n)&&Number(n)>=1&&Number(n)<=2048;
export function decode(values:unknown,limit:number,layout:Lane){
  assert.ok((layout==='cycle'||layout==='daily')&&id(limit)&&Array.isArray(values)&&values.length<=limit);
  const out:Value[]=[];
  for(const block of values){
    assert.ok(Array.isArray(block)&&block.length===5);
    const [first,metric,sources,date,cells]=block;
    assert.ok(id(first)&&Array.isArray(cells)&&cells.length>=1&&first+cells.length-1<=limit);
    assert.ok(first>(out.at(-1)?.[0]??0));
    assert.ok(Array.isArray(sources)&&sources.length>=1&&sources.length<=cells.length&&sources.every(id));
    assert.ok(layout==='cycle'||sources.length===cells.length);
    // The shared scalar reader already rejects fabricated states, non-finite numbers and impossible dates.
    const lines=readSeries([[first,metric,sources[0],date,cells]],limit);
    for(const [i,row] of lines.entries()){
      assert.ok(/^\d{4}-\d\d-\d\d$/.test(row[3]));
      row[2]=sources[i%sources.length];
      out.push(row);
    }
  }
  assert.deepEqual(encode(out,layout),values);
  return out;
}

const guide='行号区间含两端。每段依次为首行、指标、来源号表、首日、日值表。行号与日期逐日加一。数值为有效值，否则为[状态,值]。来源号仅限本报告，';
const explanation={
  daily:guide+'每天依次取一个。',
  cycle:guide+'每天依次取一个，表用尽时从头重复，止于末值。'
};
export function rewrite(body:string,layout:Lane){
  const v=JSON.parse(body);
  assert.equal(v.layout,'runs');
  const values=encode(readSeries(v.values,2048),layout);
  return JSON.stringify({...v,layout,format:explanation[layout],values});
}

export function inspect(q:Tape,body:string){
  const v=parseUniqueJson(body);
  const layout=v.layout;
  if(layout!=='cycle'&&layout!=='daily')return auditText(q,body);
  const rows=decode(v.values,q.points.length,layout);
  assert.ok(Array.isArray(v.facts)&&v.facts.length>0&&v.facts.length<=4);
  const picked=v.facts.map((f:any)=>q.facts.find(i=>i.item.evidenceId===f.id)!);
  const base=render(q,picked,'runs');
  const result=auditText(q,base);
  assert.deepEqual(rows,result.points);
  assert.deepEqual(sequence(rows),JSON.parse(base).values);
  assert.equal(body,rewrite(base,layout));
  return result;
}
