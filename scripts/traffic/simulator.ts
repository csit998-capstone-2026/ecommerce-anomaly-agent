import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import type {BusinessDataset} from '../../src/data/json-tools.ts';
import {METRIC_UNITS} from '../../src/domain/contracts.ts';

// Independent of the worksheet and the diagnosis engine. One seed stream per
// product/day makes intervention order irrelevant. Extra visitors never appear
// in the observed daily export.
const seeds={fixture:965027,development:812637,confirmation:265903};
const blocks={fixture:1,development:1,confirmation:8};
type Partition=keyof typeof seeds;
export const levels=['light','regular','busy'] as const;
export const patterns=['flat','weekend','workday','twoDays'] as const;
export const labels=['visits','outage','pay','basket','rotated','quality','targeted','burst'] as const;
type Scenario=typeof labels[number];
export type Product={partition:Partition;index:number;cell:number;weeks:2|4;
  level:typeof levels[number];pattern:typeof patterns[number]};
export function design(partition:Partition){
  assert.ok(Object.hasOwn(seeds,partition));
  return Array.from({length:blocks[partition]*24},(_,index):Product=>({
    partition,index,cell:index%24,level:levels[index%3]!,weeks:index%6<3?2:4,
    pattern:patterns[Math.floor((index%24)/6)]!,
  }));
}
const token=(s:string)=>hash('sha256',s).slice(0,18);
export function identity(p:Product){return token('visits/'+seeds[p.partition]+'/'+p.index)}
export function confirmDesign(batch:Product[],label:Partition){
  assert.deepEqual(batch,design(label));
  assert.equal(new Set(batch.map(identity)).size,batch.length);
  for(let k=0;k<24;k++)assert.equal(batch.filter(p=>p.cell===k).length,blocks[label]);
}

function stream(id:string){
  let v=parseInt(token(id).slice(0,8),16)||1;
  return ()=>{
    v^=v<<13;v^=v>>>17;v^=v<<5;
    return (v>>>0)/4294967296;
  };
}
type Entry={kind:Scenario;data:BusinessDataset;expected:number;realized:number;target:number[]};
type Daily={visitors:number;units_sold:number;stock_on_hand:number};
const keys=['units_sold','visitors','stock_on_hand'] as const;
const days=86400000;
const week=[1.12,.96,1.01,.92,.84,1.04,1.24];
function records(data:BusinessDataset,date:string,values:Daily){
  const {schemaVersion,caseId,storeId,skuId}=data.diagnosisCase;
  for(const metric of keys){
    data.observations.push({schemaVersion,caseId,storeId,skuId,observedDate:date,
      observationId:'r-'+data.observations.length,metric,value:values[metric],unit:METRIC_UNITS[metric],
      source:'daily-export',sourceUpdatedAt:date+'T23:30:00Z',fetchedAt:date+'T23:45:00Z',status:'ok'});
  }
}

export function simulate(p:Product):Entry[]{
  const id=identity(p),u=stream(id+'/profile');
  const traffic={light:37,regular:211,busy:1013}[p.level]*(.78+.58*u());
  const start=Date.UTC(2024,0,1)+Math.floor(310*u())*days;
  const date=(i:number)=>new Date(start+i*days).toISOString().slice(0,10);
  const weekday=(i:number)=>new Date(start+i*days).getUTCDay();
  const preferred=Math.floor(7*u()),peak=Math.floor(14*u());
  const conversion=.045+.07*u(),extra=.22+.48*u(),third=.08;
  const shift=.52+.24*u();
  const demand=(w:number)=>{
    if(p.pattern==='flat')return 1;
    if(p.pattern==='weekend')return [0,6].includes(w)?1.48:.80;
    if(p.pattern==='workday')return [0,6].includes(w)?.49:1.18;
    return [preferred,(preferred+1)%7].includes(w)?1.72:.72;
  };
  const before=p.weeks*7;
  const table=Array.from({length:before+14},(_,i)=>{
    const f=stream(id+'/weather/'+i),w=weekday(i);
    return {people:Math.max(1,Math.round(traffic*week[w]!*(.68+.64*f()))),demandShock:.7+.6*f(),w};
  });
  const average=Array.from({length:7},(_,w)=>{
    const matched=table.slice(0,before).filter(row=>row.w===w);
    return Math.round(matched.reduce((s,row)=>s+row.people,0)/matched.length);
  });
  return labels.map((kind,k)=>{
    const data:BusinessDataset={synthetic:true,provenance:'simulated-visitor-sheet',observations:[],
      diagnosisCase:{schemaVersion:1,caseId:'s-'+token(id+'-'+(kind==='quality'?0:k)),
        storeId:'local-'+token('store'+id),skuId:'item-'+id,
        baselineWindow:{start:date(0),end:date(before-1)},anomalyWindow:{start:date(before),end:date(before+13)}}};
    let expected=0,realized=0;
    const target:number[]=[];
    for(const [i,{people,demandShock,w}] of table.entries()){
      const post=i>=before,d=i-before;
      const factor=kind==='targeted'?(demand(w)>1?.35:.84):shift;
      const visitors=post?Math.max(1,Math.round(people*factor)):people;
      const available=!(post&&kind==='outage'&&d>=10);
      const delta=available&&post?Math.max(0,average[w]!-visitors):0;
      if(post)target.push(delta);
      const demandDay=post&&kind==='rotated'?(w+3)%7:w;
      const chance=conversion*demand(demandDay)*demandShock*
        (post&&kind==='pay'?.61:post&&kind==='burst'&&d===peak?2.1:1);
      const newcomer=kind==='quality'?chance*.5:chance;
      const repeat=post&&kind==='basket'?extra*.2:extra;
      assert.ok(chance>0&&chance<=1);
      if(delta)expected+=delta*newcomer*(1+repeat+third);
      let sold=0;
      if(available){
        const draw=stream(id+'/buyers/'+i);
        for(let j=0;j<visitors+delta;j++){
          const pay=draw(),items=1+Number(draw()<repeat)+Number(draw()<third);
          if(j<visitors){if(pay<chance)sold+=items}
          else if(pay<newcomer)realized+=items;
        }
      }
      records(data,date(i),{visitors,units_sold:sold,stock_on_hand:available?5000:0});
    }
    return {kind,data,target,expected,realized};
  });
}
