import {planRead} from '../src/algorithms/read-routing.ts';

/** Experimental ranking of already eligible offers. No credentials, permission decisions or reads. */
export interface Offer {id:string;cost:number;p:number;group?:string}
export const methods=['independent','reliable','first','retry','both'] as const;
export type Method=typeof methods[number];
type Plan=NonNullable<ReturnType<typeof planRead>>;

function validate(offers:readonly Offer[],budget:number){
  // Use the shipping validator for price, probability, identifiers, bounds and budget.
  planRead(offers,budget,0);
  for(const row of offers){
    if(row.group!==undefined&&(typeof row.group!=='string'||!row.group.trim()||row.group.length>96))
      throw Error('Invalid failure group');
  }
}

const linked=(a:Offer,b:Offer)=>a.group!==undefined&&a.group===b.group;
const rounded=(n:number)=>Math.round(n*1e9);
const byId=(a:string,b:string)=>a===b?0:a<b?-1:1;

function order(a:Plan,b:Plan){
  return Math.min(980000000,rounded(b.success))-Math.min(980000000,rounded(a.success))||
    rounded(a.expected)-rounded(b.expected)||rounded(b.success)-rounded(a.success)||
    a.worst-b.worst||byId(a.ids[0]!,b.ids[0]!)||a.ids.length-b.ids.length||
    byId(a.ids[1]??'',b.ids[1]??'');
}

/** Only the first choice is binding. On failure the remaining set must be checked again. */
export function groupPlan(offers:readonly Offer[],budget:number):Plan|undefined{
  validate(offers,budget);
  const original=planRead(offers,budget,2);
  if(!original||original.ids.length===1||offers.some(row=>row.group===undefined))return original;
  const [one,two]=original.ids.map(id=>offers.find(x=>x.id===id)!);
  // Only a shared pair can lose estimated reliability. An unaffected optimum remains optimal.
  if(!linked(one!,two!))return original;
  const alternatives:Plan[]=[];
  for(const a of offers){
    if(a.cost>budget)continue;
    alternatives.push({ids:[a.id],success:a.p,expected:a.cost,worst:a.cost});
    for(const b of offers){
      const worst=a.cost+b.cost;
      if(a===b||worst>budget)continue;
      const success=linked(a,b)?Math.max(a.p,b.p):1-(1-a.p)*(1-b.p);
      alternatives.push({ids:[a.id,b.id],success,expected:a.cost+(1-a.p)*b.cost,worst});
    }
  }
  return alternatives.sort(order)[0];
}

export function choose(eligible:readonly Offer[],remaining:number,method:Method,failed?:Offer){
  if(!methods.includes(method))throw Error('Unknown experimental policy');
  validate(eligible,remaining);
  if(failed)validate([failed],0);
  const options=eligible.filter(x=>x.id!==failed?.id&&x.cost<=remaining);
  if(method==='reliable')return options.sort((a,b)=>b.p-a.p||a.cost-b.cost||byId(a.id,b.id))[0]?.id;
  if(!failed){
    const grouped=method==='first'||method==='both';
    return (grouped?groupPlan(options,remaining):planRead(options,remaining,2))?.ids[0];
  }
  if((method==='retry'||method==='both')&&failed.p<1&&options.every(x=>x.group!==undefined)){
    const adjusted=options.map(x=>linked(failed,x)?{...x,p:Math.max(0,x.p-failed.p)/(1-failed.p)}:x)
      .filter(x=>x.p>0);
    if(adjusted.length)return planRead(adjusted,remaining,1)?.ids[0];
  }
  // A failure with p=1 contradicts the model. All-zero lower bounds also lack a useful ordering.
  return planRead(options,remaining,1)?.ids[0];
}
