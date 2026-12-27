import { hash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { operatorCode } from '../../eval/operator-provenance.ts';
import { originals,verifyInitial,verifyEquivalence } from '../../eval/operator-equivalence.ts';

const root=new URL('../../',import.meta.url);
const studies=['dispatch-study','evidence-study','routing-study','operator-study-first'] as const;
const extras=['scripts/dispatch-study.ts','scripts/evidence-study.ts','scripts/routing-study.ts',
  'src/experiments/replay.ts','package-lock.json','scripts/check-operator.ts',
  'specs/002-operator-reliability/m1.md','specs/002-operator-reliability/m2.md',
  'specs/002-operator-reliability/m3.md','eval/results/operator-corpus.json','eval/results/operator-regression.json',
  'eval/results/confirmation-first.json','eval/results/operator-equivalence.json','eval/results/operator-index.json',
  'eval/results/operator-equivalence-v2.json','eval/results/operator-index-v2.json',
  'eval/results/operator-equivalence-v3.json','eval/results/operator-index-v3.json',
  'eval/results/operator-equivalence-v4.json','eval/results/operator-index-v4.json',
  'eval/results/operator-equivalence-v5.json','eval/results/operator-index-v5.json',
  'specs/002-operator-reliability/onset-gaps.md','specs/002-operator-reliability/count-boundaries.md',
  'specs/002-operator-reliability/price-boundary.md',...Array.from({length:6},(_,i)=>'data/mock-v1/files/examples/sample-0'+(i+1)+'.json')];
const index='eval/results/operator-index-v6.json';
const fileOf=(name:string)=>'eval/results/'+name+'.json';
export const readReviewInput=(path:string)=>readFile(new URL(path,root));
type Read=typeof readReviewInput;

/** Only fixed files participate. A stored manifest can never choose a read path. */
export async function reviewInputs(read:Read=readReviewInput){
  const code=await operatorCode();
  const names=[...new Set([...code.files,...extras,...studies.map(fileOf)])].sort();
  const loaded=new Map<string,Buffer>();
  const files=await Promise.all(names.map(async path=>{
    const bytes=await read(path);
    loaded.set(path,bytes);
    return [path,hash('sha256',bytes)] as const;
  }));
  const stamp={schema:1,files:Object.fromEntries(files),digest:hash('sha256',JSON.stringify(files))};
  return {stamp,code,loaded};
}

export async function operatorReview(read:Read=readReviewInput){
  const [{stamp,code,loaded},expected]=await Promise.all([reviewInputs(read),read(index)]);
  if(!isDeepStrictEqual(stamp,JSON.parse(expected.toString())))throw Error('Operator study index mismatch');
  const [dispatch,evidence,routing,decision]=studies.map(name=>JSON.parse(loaded.get(fileOf(name))!.toString()));
  const proof=JSON.parse(loaded.get('eval/results/operator-equivalence-v5.json')!.toString());
  verifyEquivalence(proof,code);
  for(const spec of originals)verifyInitial(spec,loaded.get('eval/results/'+spec.file)!);
  if(decision.split!=='confirmation'||decision.summary.n!==960||
      decision.summary.groups!==48||dispatch.rows.length!==768||evidence.summary.cases!==294||routing.all.n!==12288)
    throw Error('Study source or population mismatch');
  return {
    schema:'operator-review-v1',fingerprint:stamp.digest,synthetic:true,controlled:true,
    replayedAt:proof.finishedAt,original:proof.previous,current:proof.source.digest,
    dispatch:dispatch.summary,evidence:evidence.summary,routing:{all:routing.all,scenarios:routing.scenarios},
    decision:decision.summary,
  };
}

// Concurrent page loads share one integrity check. Never cache stale success after a code change.
let pending:ReturnType<typeof operatorReview>|undefined;
export function sharedOperatorReview(){
  pending??=operatorReview().finally(()=>{pending=undefined;});
  return pending;
}
