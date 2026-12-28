import {readFile} from 'node:fs/promises';
import {workerParts,commonSymbols} from '../standalone/parts.ts';
import {safeWorkerSource} from '../local-update/build.ts';
const text=(file:string)=>readFile(file,'utf8');

// This is an optional worker, not a change to the normal agent or revision
// entry point. Store only the new export list and event handler in the page.
export async function stockWorker(core:string,common:string,entry:string){
  const {cut,expose,handler}=await workerParts(core,entry,commonSymbols);
  const branches=(await text('scripts/stock-order/branches.js')).replace(/^export (?=(?:async )?function )/gm,'');
  const controller=branches+'\nconst work={perform:m=>reviewStock({...agent,buildSupplementPlan:revisionAPI.buildSupplementPlan},m)};\n'+
    handler;
  safeWorkerSource(core.slice(0,cut)+expose+common+controller);
  return {cut,expose,controller};
}
