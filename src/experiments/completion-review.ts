import {hash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {completionSources,readStudy,resultPath} from '../../eval/completion-source.ts';

const expected='83d239a769e10cca9bb51f61eaaa6a4c905a17cb78f7df064cfd82098dcf0770';
type Pair={wins:number;ties:number;losses:number};
type Counts={cases:number;complete:number;full:number;ideal:number;original:number;shorter:number;
  weekday:number;adaptive:number;errors:number;early:Record<string,number>;paired:Record<string,Pair>};
type Cohort={summary:Counts;byMask:Record<string,Counts>;byGroup:Record<string,Counts>;groupResults:Record<string,Pair>};
const paired=(p:Pair)=>p.wins+p.losses+p.ties;
function aggregate(data:Cohort,cases:number,groups:number){
  const {summary,byMask,byGroup,groupResults}=data;
  if(summary.cases!==cases||Object.keys(byGroup).length!==groups||summary.errors)throw Error('Invalid cohort');
  for(const split of [byMask,byGroup]){
    const rows=Object.values(split);
    for(const field of ['cases','complete','full','original','shorter','weekday','adaptive','ideal','errors'] as const){
      if(rows.reduce((n,row)=>n+row[field],0)!==summary[field])throw Error('Invalid day count');
    }
    for(const row of rows)for(const key of ['original','shorter','weekday','adaptive'] as const){
      if(row[key]<row.ideal||row[key]>row.full||row.early[key]!>row.cases-row.complete||
        key!=='adaptive'&&paired(row.paired[key]!)!==row.cases)throw Error('Invalid paired cost');
    }
  }
  for(const key of ['original','shorter','weekday'] as const){
    const rows=Object.values(byGroup);
    const p=groupResults[key]!;
    if(paired(p)!==groups||p.wins!==rows.filter(r=>r.adaptive<r[key]).length||
      p.losses!==rows.filter(r=>r.adaptive>r[key]).length)throw Error('Invalid group comparison');
  }
  return {summary,byMask,groupResults};
}

export async function completionReview(read=readStudy){
  const [bytes,source]=await Promise.all([read(resultPath),completionSources(read)]);
  if(hash('sha256',bytes)!==expected)throw Error('Missing-day results changed');
  const data=JSON.parse(bytes.toString());
  const {schema,inventory,grid,decisions,publicSource}=data;
  if(schema!=='sales-completion-1'||!isDeepStrictEqual(data.source,source)||
    grid.cases!==31200||grid.errors||inventory.candidates!==inventory.eligible+inventory.excluded||
    !decisions.useBoundary||!decisions.usePriority)throw Error('Invalid decision study');
  return {digest:expected,schema,inventory,publicSource,grid,decisions,
    synthetic:aggregate(data.synthetic,1728,48),
    observed:aggregate(data.observed,inventory.eligible*4,inventory.withPairs)};
}
let checking:ReturnType<typeof completionReview>|undefined;
export function sharedCompletionReview(){
  checking??=completionReview().finally(()=>{checking=undefined});
  return checking;
}
