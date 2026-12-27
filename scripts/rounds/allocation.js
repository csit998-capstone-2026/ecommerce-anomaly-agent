// Maximise the sum after independently excluding each SKU's largest daily gap.
// Inputs are already eligible for the same store and pair of weeks (scanStore).
export function allocateRound(pool,slots,percent){
  const requireValid=ok=>{if(!ok)throw Error('请重新核对候选商品、名额和保留比例。')};
  requireValid(Array.isArray(pool)&&Number.isInteger(slots)&&slots>0&&slots<=5&&slots<=pool.length&&
    [80,90,95,100].includes(percent));
  const seen=new Set();
  const rows=Array.from(pool,r=>{
    requireValid(r&&typeof r.skuId==='string'&&r.skuId.trim()&&!seen.has(r.skuId));
    seen.add(r.skuId);
    const {skuId,before,after,delta,daily}=r;
    requireValid([before,after,delta,before+after].every(Number.isSafeInteger)&&after>=0&&delta===before-after&&
      delta>0&&10n*BigInt(delta)>=BigInt(before)&&Array.isArray(daily)&&daily.length===7);
    let net=0n,positive=0n;
    for(const v of daily){
      requireValid(Number.isSafeInteger(v));
      net+=BigInt(v);if(v>0)positive+=BigInt(v);
    }
    requireValid(net===BigInt(delta)&&positive<=BigInt(before));
    return {skuId,before,delta,units:net,keep:net-BigInt(Math.max(...daily))};
  }).sort((a,b)=>b.delta-a.delta||a.before-b.before||(a.skuId<b.skuId?-1:1));

  const prefix=[0n];
  for(const r of rows)prefix.push(prefix.at(-1)+r.units);
  const best=prefix[slots],required=(best*BigInt(percent)+99n)/100n;
  const baseResidual=rows.slice(0,slots).reduce((v,r)=>v+r.keep,0n);
  let states=0;
  const result=(p,exact)=>({exact,states,best,baseResidual,required,covered:p.units,residual:p.keep,
    ids:p.indices.map(i=>rows[i].skuId)});
  const fallback=()=>result({units:best,keep:baseResidual,indices:Array.from({length:slots},(_,j)=>j)},false);
  function first(a,b){
    if(a.keep!==b.keep)return a.keep>b.keep?a:b;
    for(let i=0;i<a.indices.length;i++)if(a.indices[i]!==b.indices[i])return a.indices[i]<b.indices[i]?a:b;
    return a;
  }
  const sets=Array.from({length:slots+1},()=>[]);
  sets[0].push({units:0n,keep:0n,indices:[]});
  for(const [i,r] of rows.entries()){
    // Descending cardinality keeps the previous layer intact until both paths
    // have consumed it. Each input list has unique, decreasing coverage.
    for(let n=Math.min(i+1,slots);n>=1;n--){
      const end=i+1+slots-n;
      if(end>rows.length){sets[n]=[];continue}
      const min=required-(prefix[end]-prefix[i+1]);
      const left=sets[n],right=sets[n-1],out=[];
      let a=0,b=0;
      while(a<left.length||b<right.length){
        if(states===80000)return fallback();
        states++;
        const x=left[a],y=right[b],added=y&&y.units+r.units;
        let p;
        if(!y||(x&&x.units>added))p=left[a++];
        else{
          p={units:added,keep:y.keep+r.keep,indices:[...y.indices,i]};b++;
          if(x&&x.units===added)p=first(left[a++],p);
        }
        if(p.units<min)break;
        // Equal or better residual at higher volume dominates for any suffix.
        if(!out.length||p.keep>out.at(-1).keep)out.push(p);
      }
      sets[n]=out;
    }
  }
  requireValid(sets[slots].length);
  return result(sets[slots].at(-1),true);
}
