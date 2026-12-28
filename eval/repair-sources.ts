import {hash} from 'node:crypto';
import {readFile,glob} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {inputs} from './repair-study.ts';

const root=new URL('../',import.meta.url);
export const resultPath='eval/results/repair-study.json';
export const readRepairInput=(name:string)=>readFile(new URL(name,root));
const code=[
  'src/{domain,agent,algorithms}/**/*.ts','src/data/{fixtures,json-tools,snapshot-tools}.ts',
  'src/runtime/{requests,business-state,measurements,intake,publication,read-integrity}.ts',
  'eval/{repair-sources,repair-study}.ts','scripts/repair-study.ts','specs/002-operator-reliability/read-integrity.md',
];
export async function repairSources(read=readRepairInput){
  const paths=(await Array.fromAsync(glob(code,{cwd:fileURLToPath(root)}))).map(n=>n.replaceAll('\\','/'));
  const files=[...new Set([...paths,...inputs])].sort();
  if(!files.includes('src/runtime/read-integrity.ts')||!files.includes('src/agent/diagnose.ts')||
      !files.includes('scripts/repair-study.ts'))throw Error('Incomplete read study source');
  const pairs=await Promise.all(files.map(async name=>[name,hash('sha256',await read(name))]));
  return {digest:hash('sha256',JSON.stringify(pairs)),files:Object.fromEntries(pairs)};
}
