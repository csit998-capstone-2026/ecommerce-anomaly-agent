import {hash} from 'node:crypto';
import {readFile,glob} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const root=new URL('../',import.meta.url);
export const focusPath='eval/results/focused-study.json';
export const readFocus=(name:string)=>readFile(new URL(name,root));
const code=[
  'src/{domain,agent,algorithms,assistant}/**/*.ts','src/data/{fixtures,json-tools}.ts',
  'src/runtime/{business-state,measurements,screen-review,supplements}.ts',
  'src/experiments/replay.ts','scripts/{confirmation,focused-study}.ts','eval/{focused-study,focused-sources}.ts',
  'package-lock.json','specs/002-operator-reliability/focused-questions.md',
];

export async function focusedSources(read=readFocus){
  const files=(await Array.fromAsync(glob(code,{cwd:fileURLToPath(root)}))).map(n=>n.replaceAll('\\','/')).sort();
  for(const required of ['src/assistant/evidence-focus.ts','src/assistant/local-report.ts','src/agent/diagnose.ts',
    'src/algorithms/report-budget.ts','scripts/confirmation.ts','scripts/focused-study.ts','package-lock.json']){
    if(!files.includes(required))throw Error('Missing study dependency');
  }
  const pairs=await Promise.all(files.map(async name=>[name,hash('sha256',await read(name))]));
  return {digest:hash('sha256',JSON.stringify(pairs)),files:Object.fromEntries(pairs)};
}
