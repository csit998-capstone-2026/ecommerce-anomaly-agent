import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const root=new URL('../',import.meta.url);
export const resultPath='eval/results/completion-study.json';
export const readStudy=(name:string)=>readFile(new URL(name,root));
export async function completionSources(read=readStudy){
  const files=[
    'data/uci-replay/daily.csv','data/uci-replay/manifest.json','eval/uci-replay.ts',
    'src/domain/contracts.ts','src/domain/validation.ts','src/data/json-tools.ts',
    'src/algorithms/daily-observations.ts','src/algorithms/sales-screen.ts','src/runtime/sales-completion.ts',
    'scripts/completion-study.ts','scripts/weekday-study.ts','eval/completion-source.ts',
    'specs/002-operator-reliability/completion.md',
  ];
  const pairs=await Promise.all(files.sort().map(async file=>[file,hash('sha256',await read(file))]));
  return {digest:hash('sha256',JSON.stringify(pairs)),files:Object.fromEntries(pairs)};
}
