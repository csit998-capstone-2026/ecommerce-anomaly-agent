import {readFile} from 'node:fs/promises';
import {safeWorkerSource} from '../local-update/build.ts';
import {workerParts,commonSymbols} from '../standalone/parts.ts';

export const walkSymbols=[
  ...commonSymbols,['src/data/snapshot-tools.ts','createSnapshotReadTools'],
  ['src/algorithms/verification.ts','verifyConclusion'],['src/algorithms/verification.ts','summarizeSales'],
  ['src/algorithms/ranking.ts','rankCauses'],['src/algorithms/daily-observations.ts','predatesObservedDay']
] as const;
export async function walkWorker(core:string,entry:string){
  const {cut,expose,handler}=await workerParts(core,entry,walkSymbols);
  const body=(await readFile('scripts/decision-replay/walk.js','utf8')).replace('export async function walkReport','async function walkReport');
  const controller=body+'\nconst work={perform:m=>walkReport(agent,m)};\n'+handler;
  safeWorkerSource(core.slice(0,cut)+expose+controller);
  return {cut,expose,controller};
}
