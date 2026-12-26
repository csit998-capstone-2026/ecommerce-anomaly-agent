import { createHash } from 'node:crypto';
import { glob, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const base=new URL('../',import.meta.url);
const patterns=['src/agent/**/*.ts','src/algorithms/**/*.ts','src/data/{fixtures,json-tools,snapshot-tools}.ts',
  'src/domain/**/*.ts','eval/modules-4-5.ts','eval/operator-provenance.ts','eval/operator-equivalence.ts',
  'scripts/{operator-study,operator-corpus,confirmation}.ts',
  'specs/002-operator-reliability/{m4,m5,challenge,sensitivity}.md'];

export async function operatorCode(){
  const h=createHash('sha256');
  const files=(await Array.fromAsync(glob(patterns,{cwd:fileURLToPath(base)}))).map(n=>n.replaceAll('\\','/')).sort();
  if(!files.includes('src/agent/diagnose.ts')||!files.includes('scripts/operator-study.ts'))throw Error('Missing study code');
  for(const name of files){
    h.update(name+'\0');h.update(await readFile(new URL(name,base)));h.update('\0');
  }
  return {files,digest:h.digest('hex')};
}
