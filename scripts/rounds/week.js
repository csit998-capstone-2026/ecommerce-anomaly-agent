// Removing the largest daily loss is not necessarily what changes the
// percentage threshold. Re-evaluate the denominator for each pair.
export function reviewWeek(observations){
  const list=observations.filter(x=>x.metric==='units_sold').sort((a,b)=>a.observedDate.localeCompare(b.observedDate));
  if(list.length!==14||list.some((r,i)=>!Number.isSafeInteger(r.value)||r.value<0||
    !/^\d{4}-\d{2}-\d{2}$/.test(r.observedDate)||Date.parse(r.observedDate)!==Date.parse(list[0].observedDate)+i*86400000))
    throw Error('请核对所选的 14 天销量。');
  const sum=rows=>rows.reduce((v,x)=>v+x.value,0);
  const left=list.slice(0,7),right=list.slice(7),b=sum(left),a=sum(right);
  if(!Number.isSafeInteger(b+a))throw Error('件数合计超出要求。');
  const comparisons=left.map(({observedDate:before,value},i)=>({
    before,after:right[i].observedDate,delta:b-a-(value-right[i].value),base:b-value
  }));
  const changes=comparisons.filter(v=>!v.base||10n*BigInt(v.delta)<BigInt(v.base));
  const largest=comparisons.reduce((previous,x)=>x.delta<previous.delta?x:previous);
  return {changes,largest,support:7-changes.length};
}
