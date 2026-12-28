// Slots 0/1 belong to the first topic, 2/3 to the second. Odd slots are counter-evidence.
export type Fact={id:string;slot:number;cost:number;utility:number};
type State={ids:string[];tokens:number;utility:number;mask:number};
const order=(a:string,b:string)=>a<b?-1:a>b?1:0;
const sum=(a:number,b:number)=>a+b;
const integer=(x:number,min:number,max:number)=>Number.isSafeInteger(x)&&min<=x&&x<=max;

function inputs(facts:readonly Fact[],budget:number){
  if(!integer(budget,0,1024)||facts.length>32)throw Error('Invalid note limits');
  const seen=new Set<string>();
  for(const f of facts){
    if(!f.id.trim()||seen.has(f.id)||!integer(f.slot,0,3)||
        !integer(f.cost,1,65536)||!integer(f.utility,0,10000))throw Error('Invalid note fact');
    seen.add(f.id);
  }
}
function extend(a:State,f:Fact):State{
  return {ids:[...a.ids,f.id].sort(order),tokens:a.tokens+f.cost,mask:a.mask|1<<f.slot,utility:a.utility+f.utility};
}
function coverage(mask:number){
  return Number(!!(mask&3))+Number(!!(mask&12));
}
function balanced(mask:number){
  return Number((mask&3)===3)+Number((mask&12)===12);
}
function opposing(mask:number){
  return Number(!!(mask&2))+Number(!!(mask&8));
}
function better(a:State,b:State){
  for(const score of [coverage,balanced,opposing]){
    const d=score(a.mask)-score(b.mask);
    if(d)return d>0;
  }
  if(a.utility!==b.utility)return a.utility>b.utility;
  if(a.tokens!==b.tokens)return a.tokens<b.tokens;
  // Equal masks or equally many filled slots imply equal ID counts.
  const i=a.ids.findIndex((id,i)=>id!==b.ids[i]);
  return i>=0&&a.ids[i]!<b.ids[i]!;
}

export function selectNote(facts:readonly Fact[],budget:number,locks:readonly string[]){
  inputs(facts,budget);
  let pinned:State={ids:[],tokens:0,mask:0,utility:0};
  for(const id of locks){
    const f=facts.find(x=>x.id===id);
    if(!f||pinned.mask&1<<f.slot||pinned.tokens+f.cost>budget)throw Error('Inconsistent note references');
    pinned=extend(pinned,f);
  }
  // With today's references fixed, each absent topic requires at least its cheapest summary.
  const floor=pinned.tokens+[0,1].map(t=>pinned.mask&(3<<(t*2))?0:
    Math.min(...facts.filter(x=>x.slot>>1===t).map(x=>x.cost))).reduce(sum,0);
  const extra=Number.isFinite(floor)?Math.max(0,floor-budget):null;
  const key=(s:State)=>s.mask*1025+s.tokens;
  const states=new Map([[key(pinned),pinned]]);
  let best=pinned;
  for(let slot=0;slot<4;slot++){
    if(pinned.mask&1<<slot)continue;
    const prior=[...states.values()];
    for(const fact of facts.filter(x=>x.slot===slot)){
      for(const state of prior){
        if(state.tokens+fact.cost>budget)continue;
        const next=extend(state,fact),existing=states.get(key(next));
        if(!existing||better(next,existing))states.set(key(next),next);
        if(better(next,best))best=next;
      }
    }
  }
  return {ids:best.ids,tokens:best.tokens,extra};
}

// Equal access to the requested topics. Prefer the shortest fact for each before filling in its opposite.
export function shortNote(facts:readonly Fact[],budget:number){
  inputs(facts,budget);
  const sorted=facts.toSorted((a,b)=>a.cost-b.cost||b.slot%2-a.slot%2||
    b.utility-a.utility||order(a.id,b.id));
  const selected:Fact[]=[];
  for(const byTopic of [true,false]){
    const group=(v:Fact)=>byTopic?v.slot>>1:v.slot;
    for(const f of sorted){
      if(selected.some(x=>group(f)===group(x))||f.cost>budget)continue;
      selected.push(f);budget-=f.cost;
    }
  }
  return selected.map(x=>x.id).sort(order);
}
