// Historical seven-index comparison from 53eba83. Keep separate from the current operating view.
const dayStamp=date=>{
  if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))return NaN;
  const value=Date.parse(date+'T00:00:00Z');
  return Number.isFinite(value)&&new Date(value).toISOString().slice(0,10)===date?value/86400000:NaN;
};
export function onsetSensitivity(baseline,anomaly,series){
  const start=dayStamp(baseline?.start),end=dayStamp(baseline?.end);
  const recent=dayStamp(anomaly?.start),last=dayStamp(anomaly?.end);
  if(!Array.isArray(series)||!(start+13<=end&&end<recent&&recent<=last)||
      series.length!==end-start+1+last-recent+1)return null;
  const past=[],current=[],seen=new Set();
  const sums=Array(7).fill(0n),counts=Array(7).fill(0);
  let total=0n;
  for(const row of series){
    const day=dayStamp(row?.date),value=row?.units_sold;
    if(!Number.isSafeInteger(value)||value<0||row?.metricStates?.units_sold!=='ok'||seen.has(day))return null;
    seen.add(day);
    const week=((day%7)+7)%7;
    const entry={date:row.date,week,value};
    if(start<=day&&day<=end){
      past.push(entry);sums[week]+=BigInt(value);counts[week]++;total+=BigInt(value);
    }else if(recent<=day&&day<=last)current.push(entry);
    else return null;
  }
  const byDate=(a,b)=>a.date===b.date?0:a.date<b.date?-1:1;
  past.sort(byDate);current.sort(byDate);
  let comparisons=0,building=0;
  const lows=Array.from({length:7},()=>[]);
  // A later observation no lower than an earlier one cannot be the first crossing.
  for(const row of current){
    const list=lows[row.week];
    if(list.length)building++;
    if(!list.length||row.value<list.at(-1).value)list.push(row);
  }
  // Largest whole number for which 20 * sales * days < 17 * total.
  const limit=(sum,n)=>sum===0n?-1:Number((17n*sum-1n)/(20n*BigInt(n)));
  const overall=limit(total,past.length);
  const weekdayLimits=sums.map((sum,w)=>limit(sum,counts[w]));
  function first(excluded){
    const global=excluded?limit(total-BigInt(excluded.value),past.length-1):overall;
    const thresholds=weekdayLimits.slice();
    if(excluded){
      const w=excluded.week;
      thresholds[w]=limit(sums[w]-BigInt(excluded.value),counts[w]-1);
    }
    let hit=null;
    for(const [w,list] of lows.entries()){
      const boundary=thresholds[w]=Math.min(global,thresholds[w]);
      let left=0,right=list.length;
      while(left<right){
        const mid=Math.floor((left+right)/2);
        comparisons++;
        if(list[mid].value<=boundary)right=mid;
        else left=mid+1;
      }
      const row=list[left];
      if(row&&(!hit||row.date<hit.date))hit=row;
    }
    return {hit,thresholds};
  }
  const original=first(),changes=[];
  const average=past.reduce((n,r)=>n+r.value,0)/past.length;
  const sumsFloat=Array(7).fill(0);
  for(const row of past)sumsFloat[row.week]+=row.value;
  const reference=current.find(r=>r.value<.85*Math.min(average,sumsFloat[r.week]/counts[r.week]));
  for(const row of past){
    const next=first(row);
    if(next.hit?.date===original.hit?.date)continue;
    const tested=!next.hit||original.hit&&original.hit.date<next.hit.date?original.hit:next.hit;
    changes.push({excluded:row.date,count:row.value,after:next.hit?.date??null,tested:tested.date,sold:tested.value,
      beforeLimit:original.thresholds[tested.week],afterLimit:next.thresholds[tested.week]});
  }
  return {original:original.hit?.date??null,compatible:reference?.date===original.hit?.date,
    checked:past.length,changes,comparisons,building};
}
