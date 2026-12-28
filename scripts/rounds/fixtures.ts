import assert from 'node:assert/strict';
import * as csv from '../../web/daily-csv.js';
import {scanStore} from './screen.js';
import {random} from './simulate.ts';

export const batches={development:{n:40,seed:679831},confirmation:{n:320,seed:904271}};
export const regimes=['mixed','sudden','returned','shared','regular'] as const;
export type Batch=keyof typeof batches;
export type Mode=typeof regimes[number];
export type Outcome={lost:number;net:number};
const header='date,store_id,sku_id,units_sold';
const sum=(xs:number[])=>xs.reduce((s,v)=>s+v,0);
const sequence=(n:number,f:(i:number)=>number)=>Array.from({length:n},(_,i)=>f(i));
const date=(start:string,i:number)=>new Date(Date.parse(start)+i*86400000).toISOString().slice(0,10);

export function fixtures(batch:Batch,store:number){
  const config=batches[batch];
  assert.ok(config&&Number.isInteger(store)&&store>=0&&store<config.n);
  const draw=random(config.seed+Math.imul(1+store,0x9e3779b9));
  const int=(n:number)=>Math.floor(draw()*n);
  const z=()=>Math.max(-2.5,Math.min(2.5,sum(sequence(12,()=>draw()))-6));
  const week=[1,.98,1.05,.91,1.06,...(store%2?[1.7,1.95]:[1.04,1.12])];
  const sigma=store%4>=2?.21:.07,common=sequence(21,()=>1+.06*z()),shock=int(7);
  const deck=sequence(24,i=>i%6);
  for(let i=23;i>0;i--){const j=int(i+1);[deck[i],deck[j]]=[deck[j]!,deck[i]!]}
  const products=deck.map((tag,i)=>{
    const mean=12*30**draw(),cut=(25+int(46))/100;
    const units=sequence(21,j=>{
      const expected=mean*week[j%7]!*common[j]!;
      return Math.max(0,Math.round(expected*(1+sigma*z())+Math.sqrt(expected)*z()));
    });
    return {skuId:'SKU'+String(i+1).padStart(2,'0'),tag,cut,units,
      date:int(7),start:5+int(2),bulk:Math.round(mean*(1.5+4*draw()))};
  });

  function sample(mode:Mode){
    const lines=[header],truth=new Map<string,Outcome>();
    for(const {skuId,tag,cut,units,date:spike,start,bulk} of products){
      const regular=mode==='regular';
      const exposed=units.slice(0,7).map((v,j)=>v+(tag===3&&j===spike&&!regular?bulk:0));
      const observed=units.slice(7,14).map((v,j)=>{
        const affected=tag===1||tag===2&&j>=start||tag===4&&(regular||j===spike)||tag===5&&j<4;
        const adjusted=affected?Math.round(v*(1-cut)):v;
        return mode==='shared'&&j===shock?Math.round(adjusted*.2):adjusted;
      });
      [...exposed,...observed].forEach((v,j)=>lines.push([date('2025-11-03',j),'S'+store,skuId,v].join(',')));
      const potential=units.slice(14);
      const actual=potential.map((v,j)=>{
        const affected=mode==='sudden'?tag===2||tag===4:mode==='returned'?tag===5&&j<4:
          tag===1||tag===2||regular&&tag===4;
        return affected?Math.round(v*(1-cut)):v;
      });
      truth.set(skuId,{lost:sum(potential)-sum(actual),net:sum(exposed)-sum(actual)});
    }
    return {text:lines.join('\n')+'\n',truth};
  }
  return Object.fromEntries(regimes.map(m=>[m,sample(m)])) as Record<Mode,ReturnType<typeof sample>>;
}

// Strict suitability check only. No imputation and no assumption that an
// unknown Saturday proves the retailer was closed.
export function calendar(raw:string){
  const [title,...rows]=raw.trim().split(/\r?\n/);
  assert.equal(title,'skuId,observedDate,units_sold');
  const dates=rows.map(line=>{
    const [sku,day,n]=line.split(',');
    assert.ok(sku&&day&&n);return {day,record:[day,'UCI',sku,n].join(',')};
  });
  return Array.from({length:4},(_,i)=>{
    const start=date('2011-09-05',14*i),end=date(start,13);
    const valid=dates.filter(v=>v.day>=start&&v.day<=end);
    const used=new Set(valid.map(r=>r.day));
    const missing=Array.from({length:14},(_,j)=>date(start,j)).filter(d=>!used.has(d));
    const view=scanStore([header,...valid.map(v=>v.record)].join('\n'),csv);
    assert.equal(view.end,end);
    return {start,end,present:view.total,details:view.excluded,comparable:view.comparable,missing};
  });
}
