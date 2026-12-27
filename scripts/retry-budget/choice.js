// Only vetted, current quotes for one metric of a single input are accepted.
// The caller owns authorization, admission, billing and snapshot verification.
export const retrySlots=64;
export const retryMethods=['reference','conservative','average','half','single','balanced'];
export function retryKey(version,metric,failedId){
  if(typeof version!=='string'||!/^[a-f0-9]{64}$/.test(version)||
     !['units_sold','visitors','paid_orders','stock_on_hand','price','promotion_active'].includes(metric)||
     typeof failedId!=='string'||!failedId.trim()||failedId.length>96)throw Error('Invalid retry key');
  return JSON.stringify(['retry-budget.v1',version,metric,failedId]);
}
export async function retryBucket(version,metric,failedId){
  const bytes=new TextEncoder().encode(retryKey(version,metric,failedId));
  const result=await crypto.subtle.digest('SHA-256',bytes);
  return new Uint8Array(result)[0]%retrySlots;
}

export function makeRetryPlanner(planRead){
  const slots=retrySlots,d=1_000_000;
  const byId=(a,b)=>a.id===b.id?0:a.id<b.id?-1:1;
  const ppm=x=>Math.round(x.p*d);
  const prefer=(a,b)=>b.p-a.p||a.cost-b.cost||byId(a,b);
  const best=(options,field)=>[...options].sort((a,b)=>b[field]-a[field]||a.cost-b.cost||
    b.independent+b.common-a.independent-a.common||byId(a,b))[0];
  const split=(x,y=x,n=slots)=>{
    if(x===y||!n||n===slots)return [{id:(n?x:y).id,n:slots}];
    return [{id:x.id,n},{id:y.id,n:slots-n}].sort(byId);
  };
  function plan(vetted,remaining,failed){
    planRead(vetted,remaining,0);
    planRead([failed],0,0);
    for(const row of [...vetted,failed]){
      if(row.group!==undefined&&(typeof row.group!=='string'||!row.group.trim()||row.group.length>96))
        throw Error('Invalid failure group');
    }
    const live=vetted.filter(r=>r.id!==failed.id&&r.cost<=remaining);
    const refId=planRead(live,remaining,1)?.ids[0];
    const ref=live.find(r=>r.id===refId);
    function fallback(reason){
      const model=()=>({parts:ref?split(ref):[],regret:null,independent:null,common:null,
        costNumerator:(ref?.cost??0)*slots});
      return {reason,cap:ref?.cost??0,reference:ref?.id??null,alternatives:[],
        models:Object.fromEntries(retryMethods.map(name=>[name,model()]))};
    }
    if(!ref)return fallback('no_backup');
    const bounded=live.filter(r=>r.cost<=ref.cost).sort(byId);
    if(failed.p===1)return fallback('inconsistent');
    if([failed,...bounded].some(r=>r.group===undefined))return fallback('unknown_group');
    if([failed,...bounded].some(r=>ppm(r)/d!==r.p))return fallback('precision');
    const a=ppm(failed);
    const alternatives=bounded.map(row=>{
      const b=ppm(row),shared=failed.group===row.group;
      const independent=a*d+(d-a)*b;
      const common=shared?Math.max(a,b)*d:independent;
      return {id:row.id,cost:row.cost,p:row.p,shared,independent,common,average:independent+common};
    });
    const index=new Map(alternatives.map(row=>[row.id,row]));
    const solo=best(alternatives,'independent'),common=best(alternatives,'common');
    function score(parts){
      const total=field=>parts.reduce((n,p)=>n+p.n*index.get(p.id)[field],0);
      const a=total('independent'),b=total('common');
      return {parts,independent:a,common:b,costNumerator:total('cost'),
        regret:Math.max(slots*solo.independent-a,slots*common.common-b)};
    }
    function compare(a,b){
      const s=a.parts,t=b.parts;
      return a.regret-b.regret||b.independent+b.common-a.independent-a.common||
        a.costNumerator-b.costNumerator||s.length-t.length||byId(s[0],t[0])||s[0].n-t[0].n||
        (s.length>1?byId(s[1],t[1]):0);
    }
    const single=alternatives.map(row=>score(split(row))).sort(compare)[0];
    const near=alternatives.filter(r=>r.shared).sort(prefer)[0];
    const far=alternatives.filter(r=>!r.shared).sort(prefer)[0];
    let balanced=single;
    // The best marginal in each class weakly dominates every other member
    // at both endpoints. Only these two representatives need to be mixed.
    if(near&&far)for(let i=1;i<slots;i++){
      const solution=score(split(near,far,i));
      if(compare(solution,balanced)<0)balanced=solution;
    }
    return {reason:'ready',cap:ref.cost,reference:ref.id,alternatives,models:{
      reference:score(split(ref)),conservative:score(split(common)),
      average:score(split(best(alternatives,'average'))),half:score(split(solo,common,slots/2)),single,balanced
    }};
  }
  function pick(result,method,slot){
    if(!Number.isInteger(slot)||slot<0||slot>=slots||!retryMethods.includes(method))throw Error('Invalid retry choice');
    for(const part of result.models[method].parts){
      if(slot<part.n)return part.id;
      slot-=part.n;
    }
    if(result.reason!=='no_backup')throw Error('Incomplete retry grid');
  }
  return {plan,pick};
}
