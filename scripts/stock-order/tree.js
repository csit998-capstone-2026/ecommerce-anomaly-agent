// Each world has one bit per missing date. A set bit denotes zero stock.
// The rows are equally weighted *for ordering*, never interpreted as a prior.
export function stockTree(table){
  const invalid=()=>Error('库存试算的日期、组合或核对状态无效。');
  if(!Array.isArray(table)||table.length<2||table.length>64||!Number.isInteger(Math.log2(table.length)))throw invalid();
  const values=[...table];
  if(values.some(v=>typeof v!=='string'||!v))throw invalid();
  const width=values.length,days=Math.log2(width),memo=new Map();
  const valid=n=>Number.isInteger(n)&&n>=0&&n<width;
  function inspect(zero=0,positive=0){
    if(!valid(zero)||!valid(positive)||(zero&positive))throw invalid();
    const key=zero*width+positive;
    if(memo.has(key))return memo.get(key);
    const remaining=[],count=new Map();
    for(let mask=0;mask<width;mask++){
      if((mask&zero)!==zero||mask&positive)continue;
      remaining.push(mask);
      const value=values[mask];count.set(value,(count.get(value)??0)+1);
    }
    const size=remaining.length,actions=Object.freeze([...count.keys()].sort());
    const entropy=Math.log2(size)-[...count.values()].reduce((s,n)=>s+n*Math.log2(n),0)/size;
    const options=[];
    let best;
    if(actions.length>1)for(let day=0;day<days;day++){
      const bit=1<<day;
      if((zero|positive)&bit)continue;
      let pairs=0;
      for(const m of remaining)if(!(m&bit)&&values[m]!==values[m|bit])pairs++;
      const a=inspect(zero|bit,positive),b=inspect(zero,positive|bit);
      const sum=size+a.sum+b.sum,worst=1+Math.max(a.worst,b.worst);
      const gain=Math.max(0,entropy-(a.entropy+b.entropy)/2);
      const option=Object.freeze({day,sum,worst,pairs,gain});
      options.push(option);
      if(!best||sum<best.sum||sum===best.sum&&worst<best.worst)best=option;
    }
    if(best&&!best.pairs)throw invalid();
    const result=Object.freeze({zero,positive,size,actions,entropy,options:Object.freeze(options),
      next:best?.day??-1,sum:best?.sum??0,worst:best?.worst??0});
    memo.set(key,result);
    return result;
  }
  return inspect;
}
