import {hash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {readFocus,focusPath,focusedSources} from '../../eval/focused-sources.ts';
import type {summarizeQuestions} from '../../eval/focused-study.ts';

const expected='3f64a96a167d504a819fe306abbec14ba978794de73e254a2ddfd6e35a5f587b';

export async function focusedReview(read=readFocus){
  const [file,source]=await Promise.all([read(focusPath),focusedSources(read)]);
  if(hash('sha256',file)!==expected)throw Error('Question experiment ledger changed');
  const stored=JSON.parse(file.toString());
  if(stored.schema!=='focused-questions-1'||!isDeepStrictEqual(stored.source,source)){
    throw Error('Question experiment inputs changed');
  }
  const summary:ReturnType<typeof summarizeQuestions>=stored.summary;
  if(summary.cases!==288||summary.questions!==14||summary.conditions.length!==10||
    stored.cases.length!==summary.cases||stored.templates.length!==summary.questions)throw Error('Incomplete question matrix');
  for(const row of summary.conditions){
    if(row.n!==summary.cases*summary.questions||row.eligible+row.unanswerable!==row.n)throw Error('Question totals do not match');
    for(const k of ['allCovered','paired'] as const){
      if(row.focused[k]-row.strength[k]!==row.pairedDelta[k].wins-row.pairedDelta[k].losses)throw Error('Invalid paired delta');
    }
  }
  return {schema:stored.schema,digest:expected,synthetic:true,tokenizer:stored.tokenizer,summary};
}
let pending:ReturnType<typeof focusedReview>|undefined;
export function sharedFocusedReview(){
  pending??=focusedReview().finally(()=>{pending=undefined});
  return pending;
}
