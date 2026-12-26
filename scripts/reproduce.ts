import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {extendedReview} from '../src/experiments/review.ts';
import {sourceSnapshot} from '../eval/source-snapshot.ts';

const archives: Record<string,string> = {
  'confirmation-first.json':'c49a16fbd9d780d7a7f4ae4c0b60742974b9da5687376ec72bc9cbbf0c26482f',
  'independent-review-first.json':'5bca1d1abb02701df4c27021814e476a401a70be19e213258bc550ebbcd280b7',
  'scenario-shift-first.json':'b5634fc1f5ca9cd2792cafee8f8020cc10de03c5a332e22c8a4c097e9551d736',
};
export const extendedScripts = ['m12-challenge','m2-balanced','token-audit','token-crosscheck',
  'm3-challenge','m45-challenge','uci-replay','supply-challenge','scenario-shift','order-check'] as const;

export async function checkArchives(load:(url:URL)=>Promise<Buffer> = url=>readFile(url)){
  for (const [name,expected] of Object.entries(archives)){
    const contents=await load(new URL('../eval/results/'+name,import.meta.url));
    if(hash('sha256',contents)!==expected) throw Error('Changed first-run archive: '+name);
  }
}

if (import.meta.main) {
  await checkArchives();
  const start=await sourceSnapshot();
  const scripts=['scripts/score-mock-bundle.ts',...extendedScripts.map(name=>'eval/'+name+'.ts'),'scripts/confirmation.ts'];
  for (const script of scripts) {
    console.log('▶',script);
    const args=script==='scripts/confirmation.ts'?[script,'--check']:[script];
    const r=spawnSync(process.execPath,args,{cwd:new URL('../',import.meta.url),stdio:'inherit'});
    if(r.error) throw r.error;
    if(r.status!==0) throw Error('Failed experiment: '+script);
  }
  await checkArchives();
  const result=await extendedReview();
  if(!result.sourceCurrent || result.liveHash!==start.sourceSha256) {
    throw Error('Source or method changed during evaluation. Re-run after editing.');
  }
  console.log('All paired experiments completed against source',result.liveHash);
}
