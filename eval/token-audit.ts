import { hash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { getEncoding } from 'js-tiktoken';
import { selectContext, type ContextChunk } from '../src/algorithms/context-budget.ts';
import { sourceSnapshot } from './source-snapshot.ts';

type Row = {caseId:string; input: { chunks:ContextChunk[]; budgetTokens:number } };
type Label = {caseId:string; expected:{requiredFacts:{chunkId:string; text:string}[]}};
const base = new URL('../data/mock-v1/files/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', base),'utf8'));
async function load(name:string) {
  const path = 'evaluation/budget.' + name + '.json';
  const bytes = await readFile(new URL(path,base));
  if (hash('sha256',bytes) !== manifest.sha256[path]) throw Error('Changed frozen input: ' + path);
  return JSON.parse(bytes.toString());
}
const inputs: Row[] = await load('inputs');
const gold: Label[] = await load('labels');
const labels = new Map(gold.map(row=>[row.caseId,row.expected.requiredFacts]));
if (new Set(inputs.map(row=>row.caseId)).size !== inputs.length ||
    labels.size !== inputs.length || labels.size !== gold.length) throw Error('Duplicate or missing cases');

function audit(encodingName: 'cl100k_base'|'o200k_base') {
  const tokenizer = getEncoding(encodingName);
  const cache = new Map<string,number>();
  const count = (s:string) => {
    if (!cache.has(s)) cache.set(s,tokenizer.encode(s,[],[]).length);
    return cache.get(s)!;
  };
  const cases = inputs.map(({caseId,input:{chunks,budgetTokens}}) => {
    const estimate = selectContext(chunks, budgetTokens);
    const actual = selectContext(chunks, budgetTokens, count);
    let remaining = budgetTokens;
    const fifo = chunks.flatMap(chunk => {
      const n = count(chunk.summaryText);
      if (n > remaining) return [];
      remaining -= n;
      return [{ id:chunk.id,text:chunk.summaryText }];
    });
    // Scoring is separate from selection. Retain every over-budget case.
    const facts = labels.get(caseId);
    if (!facts) throw Error('Missing labels ' + caseId);
    function score(items:{id:string;text:string}[], accounted:number) {
      const measured = items.reduce((n,item)=>n + tokenizer.encode(item.text,[],[]).length, 0);
      const retained = facts!.filter(f => items.some(q => q.id===f.chunkId && q.text.includes(f.text))).length;
      return {accounted, measured, retained, withinBudget: measured<=budgetTokens};
    }
    const result = {caseId, budgetTokens, required:facts.length,
      estimate:score(estimate.items,estimate.estimatedTokens), counted:score(actual.items,actual.estimatedTokens),
      fifo:score(fifo,budgetTokens-remaining)};
    if (!result.counted.withinBudget || result.counted.measured!==result.counted.accounted) throw Error('Counter mismatch');
    return result;
  });
  function totals(key:'estimate'|'counted'|'fifo') {
    const selected = cases.map(row=>row[key]);
    return {overflows:selected.filter(row=>!row.withinBudget).length,
      retained:selected.reduce((n,row)=>n+row.retained,0),
      compliantRetained:selected.reduce((n,row)=>n+(row.withinBudget?row.retained:0),0),
      absoluteError:selected.reduce((n,row)=>n+Math.abs(row.measured-row.accounted),0)};
  }
  return { count:cases.length, required:cases.reduce((n,row)=>n+row.required,0),
    estimate:totals('estimate'),counted:totals('counted'),fifo:totals('fifo'),cases };
}
const result = {
  source: await sourceSnapshot(), dataset:'mock-v1', synthetic:true, split:'evaluation',
  tokenizer:'js-tiktoken 1.0.21', scope:'Sum of separately encoded selected text fields, no message framing or model API.',
  cl100k_base:audit('cl100k_base'),o200k_base:audit('o200k_base'),
};
await writeFile(new URL('results/token-audit.json',import.meta.url),JSON.stringify(result,null,2)+'\n');
for (const name of ['cl100k_base','o200k_base'] as const) {
  const {cases,...summary}=result[name];
  console.log(name, summary);
}
