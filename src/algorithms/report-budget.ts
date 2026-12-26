import type { Cause, Evidence } from '../domain/contracts.ts';
import { estimateTokensHeuristic, type ContextChunk, type ContextSelection, type SelectedContextChunk } from './context-budget.ts';

type Focus={ lead?:Cause; later?:Cause };
const category:Record<Cause,ContextChunk['category']>={
  stockout:'stockout',traffic_decline:'traffic_change',conversion_decline:'sales_change',
  price_or_promotion_change:'price_change',
};

export function reportChunks(evidence:readonly Evidence[]):ContextChunk[]{
  return evidence.map(item=>({
    id:item.evidenceId,
    category:item.polarity==='contradicts'?'counter_evidence':category[item.cause],
    fullText:item.explanation+' Evidence IDs: '+item.observationIds.join(', '),
    summaryText:item.explanation,
    importance:Math.min(1,item.strength*item.quality*item.temporalMatch),
  }));
}

interface Choice {mask:number;utility:number;cost:number;rows:number[]}
const better=(a:Choice,b:Choice)=>a.mask>b.mask||a.mask===b.mask&&(
  a.utility>b.utility||a.utility===b.utility&&(a.cost<b.cost||
    a.cost===b.cost&&a.rows.length>b.rows.length));

// The four bits encode a lexicographic preference, not learned probabilities.
// Keep all feasible costs per coverage mask. A future union can erase a mask lead.
export function selectReportContext(evidence:readonly Evidence[], focus:Focus, budget:number,
    counter:(s:string)=>number=estimateTokensHeuristic):ContextSelection {
  if (!Number.isSafeInteger(budget)||budget<0)throw Error('Invalid evidence budget');
  const counts=new Map<string,number>();
  function cost(s:string){
    if (!s.trim()) throw Error('Empty evidence text');
    if (!counts.has(s)){
      const n=counter(s);
      if(!Number.isSafeInteger(n)||n<1)throw Error('Invalid token count');
      counts.set(s,n);
    }
    return counts.get(s)!;
  }
  const ids=new Set<string>();
  const unique=new Map<string,Evidence>();
  const order=(a:string,b:string)=>a<b?-1:a>b?1:0;
  const sorted=evidence.toSorted((a,b)=>order(a.evidenceId,b.evidenceId));
  for(const e of sorted){
    if(!e.evidenceId?.trim()||ids.has(e.evidenceId))throw Error('Empty or duplicate evidence ID');
    ids.add(e.evidenceId);
    const key=JSON.stringify([e.caseId,e.cause,e.polarity,e.explanation,e.eventDay,e.salesDropDay,
      e.temporalRole,e.observationIds.toSorted()]);
    const old=unique.get(key);
    if(!old||e.strength*e.quality*e.temporalMatch>old.strength*old.quality*old.temporalMatch)unique.set(key,e);
  }
  const facts=[...unique.values()];
  const entries=reportChunks(facts).map((chunk,i)=>{
    const row=facts[i]!, support=row.polarity==='supports';
    const mask=support?(row.cause===focus.lead?8:0)|(row.cause===focus.later?1:0):4|(row.cause===focus.lead?2:0);
    const importance=chunk.importance!;
    if(!Number.isFinite(importance)||importance<0)throw Error('Invalid evidence quality');
    const full=cost(chunk.fullText),summary=cost(chunk.summaryText);
    const base=Math.min(full,summary);
    return {chunk,mask,base,extra:full-base,utility:1+Math.round(importance*10000)};
  });

  const empty:Choice={mask:0,utility:0,cost:0,rows:[]};
  const choices=new Map<string,Choice>([['0:0',empty]]);
  let best=empty;
  for(const [i,entry] of entries.entries()){
    for(const prior of [...choices.values()]){
      if(entry.base>budget-prior.cost)continue;
      const candidate={mask:prior.mask|entry.mask,utility:prior.utility+entry.utility,
        cost:prior.cost+entry.base,rows:[...prior.rows,i]};
      const key=candidate.mask+':'+candidate.cost;
      const existing=choices.get(key);
      if(!existing||better(candidate,existing))choices.set(key,candidate);
      if(better(candidate,best))best=candidate;
    }
  }
  const chosen=best.rows.map(i=>entries[i]!);
  let spare=budget-best.cost;
  const upgraded=new Set<string>();
  for(const e of chosen.filter(e=>e.extra>0).sort((a,b)=>b.utility/b.extra-a.utility/a.extra||
      order(a.chunk.id,b.chunk.id))){
    if(e.extra<=spare){upgraded.add(e.chunk.id);spare-=e.extra;}
  }
  const items=chosen.map(({chunk,base,extra}):SelectedContextChunk=>{
    ids.delete(chunk.id);
    const full=extra===0||upgraded.has(chunk.id);
    return {id:chunk.id,category:chunk.category,mode:full?'full':'summary',
      text:full?chunk.fullText:chunk.summaryText,estimatedTokens:base+(full?extra:0)};
  });
  return {items,omittedIds:[...ids],estimatedTokens:budget-spare};
}
