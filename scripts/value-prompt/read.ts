import assert from 'node:assert/strict';
import {METRIC_UNITS} from '../../src/domain/contracts.ts';
import {parseUniqueJson} from '../../src/runtime/input-format.ts';
import {expand} from '../context-packet.ts';
import {render,layouts,type Tape,type Value} from './format.ts';

function id(n:unknown,cap:number):n is number{
  return typeof n==='number'&&Number.isSafeInteger(n)&&n>0&&n<=cap;
}

export function readSeries(raw:unknown,cap:number){
  assert.ok(id(cap,2048)&&Array.isArray(raw)&&raw.length<=cap);
  const values:Value[]=[];
  for(const row of raw){
    assert.ok(Array.isArray(row)&&row.length===5);
    const [first,m,s,day,cells]=row;
    assert.ok(id(first,cap)&&id(s,2048)&&typeof m==='string'&&Object.hasOwn(METRIC_UNITS,m));
    assert.ok(typeof day==='string'&&/^\d{4}-\d\d-\d\d$/.test(day));
    const date=new Date(day+'T00:00:00Z');
    assert.equal(date.toISOString().slice(0,10),day);
    assert.ok(Array.isArray(cells)&&cells.length>0&&first+cells.length-1<=cap&&first>(values.at(-1)?.[0]??0));
    for(const [delta,cell] of cells.entries()){
      assert.ok(typeof cell==='number'||Array.isArray(cell)&&cell.length===2&&['undated','stale','missing','error'].includes(cell[0]));
      const [state,n]=typeof cell==='number'?['valid',cell]:cell;
      assert.ok(state==='missing'||state==='error'?n===null:Number.isFinite(n)&&n>=0);
      values.push([first+delta,m,s,date.toISOString().slice(0,10),state,n]);
      date.setUTCDate(date.getUTCDate()+1);
    }
  }
  return values;
}

export function auditText(q:Tape,body:string){
  const pack=parseUniqueJson(body);
  assert.ok(layouts.includes(pack.layout)&&Array.isArray(pack.facts)&&pack.facts.length>0&&pack.facts.length<=4);
  const chosen=pack.facts.map((v:any)=>{
    const expected=q.facts.find(f=>f.item.evidenceId===v.id);
    assert.ok(expected);
    const {item:e,numbers}=expected;
    assert.equal(v.topic,e.cause);assert.equal(v.side,e.polarity);
    assert.equal(v.text,e.explanation);
    assert.deepEqual(expand(v.rows,q.points.length),numbers);
    return expected;
  }) as Tape['facts'];
  const slots=chosen.map(f=>f.slot);
  assert.equal(slots.length,new Set(slots).size);
  const expected=[...new Set(chosen.flatMap(f=>f.numbers))].sort((a,b)=>a-b).map(n=>q.points[n-1]!);
  let points:Value[];
  if(pack.layout==='copies'){
    assert.ok(Array.isArray(pack.values)&&pack.values.length===chosen.length);
    const map=new Map<number,Value>();
    for(const [i,f] of chosen.entries()){
      const lines=readSeries(pack.values[i],q.points.length);
      assert.deepEqual(lines,f.numbers.map(n=>q.points[n-1]!));
      for(const v of lines)map.set(v[0],v);
    }
    points=[...map.values()].sort((a,b)=>a[0]-b[0]);
  }else points=pack.layout==='rows'?pack.values:readSeries(pack.values,q.points.length);
  assert.deepEqual(points,expected);
  assert.equal(body,render(q,chosen,pack.layout));
  return {ids:chosen.map(f=>f.item.evidenceId),slots,points};
}
