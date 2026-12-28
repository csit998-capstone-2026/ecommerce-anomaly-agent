import assert from 'node:assert/strict';
import {hash,createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {confirmationData} from './confirmation.ts';
import {createJsonReadOnlyTools} from '../src/data/json-tools.ts';
import {diagnoseWithTools} from '../src/agent/diagnose.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {compareQuestions,summarizeQuestions,questionBank} from '../eval/focused-study.ts';
import {readFocus,focusPath,focusedSources} from '../eval/focused-sources.ts';

const mode=process.argv[2];
assert.ok(['--record','--check'].includes(mode),'Use --record for a new study or --check to replay it.');
const before=await focusedSources();
const {inputs}=confirmationData();
assert.equal(inputs.length,288);
assert.equal(new Set(inputs.map(d=>d.diagnosisCase.caseId)).size,288);
const rawCount=await localTokenizer(),cache=new Map<string,number>();
function count(text:string){
  if(!cache.has(text))cache.set(text,rawCount(text));
  return cache.get(text)!;
}
const rows:ReturnType<typeof compareQuestions>=[];
const rowsHasher=createHash('sha256'),cases:string[]=[];
for(const input of inputs){
  const r=await diagnoseWithTools(input.diagnosisCase,createJsonReadOnlyTools(input));
  const probes=compareQuestions(r,count);
  rows.push(...probes);
  const canonical=JSON.stringify(probes)+'\n';
  rowsHasher.update(canonical);
  cases.push(hash('sha256',canonical));
}
const summary=summarizeQuestions(rows);
assert.equal(summary.conditions.length,10);
assert.equal(summary.cases,288);
for(const condition of summary.conditions)assert.equal(condition.n,4032);
assert.deepEqual(await focusedSources(),before,'Inputs changed while running');
const result={schema:'focused-questions-1',source:before,
  scope:'288 known synthetic regression inputs. Fourteen fixed prompts. Ten correlated budget and citation limits.',
  tokenizer:'cl100k_base per fragment',templates:questionBank,inputsHash:hash('sha256',JSON.stringify(inputs)),
  probesHash:rowsHasher.digest('hex'),cases,summary};
if(mode==='--record')await writeFile(new URL('../'+focusPath,import.meta.url),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
else assert.deepEqual(result,JSON.parse((await readFocus(focusPath)).toString()));
console.log(hash('sha256',await readFocus(focusPath)),result.probesHash);
console.table(summary.conditions.map(x=>({
  budget:x.budget,cap:x.cap,eligible:x.eligible,unanswerable:x.unanswerable,
  general:x.general.allCovered,strength:x.strength.allCovered,focused:x.focused.allCovered,
  outside:x.focused.outsideBudget,offTopic:x.focused.unrelated,emptyRefs:x.focused.noEvidenceCitation,
  both:x.compareBoth,dual:x.pairsAvailable,pairsStrength:x.strength.paired,pairsFocused:x.focused.paired,
  pairWins:x.pairedDelta.paired.wins,pairLosses:x.pairedDelta.paired.losses,
})));
console.log('Passed declared checks:',summary.promote);
assert.ok(summary.promote,'One or more reference checks did not pass');
