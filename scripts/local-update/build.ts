import {stripTypeScriptTypes} from 'node:module';
import {readFile} from 'node:fs/promises';
import {Script} from 'node:vm';
import assert from 'node:assert/strict';
import {engineBundle} from '../standalone/build.ts';

export const safeWorkerSource=(s:string)=>{
  assert.doesNotMatch(s,/<\/script|^[ \t]*(?:import|export)\s+|node:|\b(?:process|Buffer|sessionStorage|localStorage|indexedDB|document|WebSocket|XMLHttpRequest|globalThis)\b|\b(?:require|fetch|eval|import|Function)\s*\(/im);
  new Script(s,{filename:'offline-supplements.js'});
};

// Keep the server's gap ordering, replacement rules, exact observation IDs and intake restrictions.
export async function updateBundle(raw?:string){
  let body=stripTypeScriptTypes(raw??await readFile('src/runtime/supplements.ts','utf8'));
  function adapt(before:string,after:string){
    assert.equal(body.split(before).length,2,'Unexpected supplement boundary '+before);
    body=body.replace(before,()=>after);
  }
  adapt("import { hash } from 'node:crypto';",'');
  const dependencies=new Map([
    ['./intake.ts','acceptBusinessInput'],['../domain/contracts.ts','METRIC_UNITS'],
    ['../algorithms/daily-observations.ts','predatesObservedDay'],['./measurements.ts','dailyProjection'],
    ['./requests.ts','HttpRequestError']
  ]);
  const modules:string[]=[];
  for(const [,members,path] of [...body.matchAll(/^import \{([^}\n]+)\} from '([^'\n]+)';/gm)]){
    const name=members!.replace(/[ ,]/g,'');
    assert.ok(dependencies.has(path!));assert.equal(dependencies.get(path!),name);dependencies.delete(path!);
    const resolved=path!.startsWith('../')?'src/'+path!.slice(3):'src/runtime/'+path!.slice(2);
    modules.push('const {'+name+'}='+(await engineBundle(resolved)).source+';');
    adapt("import {"+members+"} from '"+path+"';",'');
  }
  assert.equal(dependencies.size,0);
  modules.push('const {browserVersion,snapshotDigest,localInputToIso}='+(await engineBundle('web/intake.js')).source+';');
  for(const name of ['buildSupplementPlan','changedSlots','applySupplement'])
    adapt('export function '+name+'(',(name==='applySupplement'?'async ':'')+'function '+name+'(');
  adapt("hash('sha256',JSON.stringify(fresh))",'(await snapshotDigest(JSON.stringify(fresh)))');
  adapt('Buffer.byteLength(JSON.stringify(result))','new TextEncoder().encode(JSON.stringify(result)).byteLength');
  const code="(()=>{\n'use strict';\n"+modules.join('\n')+'\n'+body.trim()+
    '\nreturn {buildSupplementPlan,changedSlots,applySupplement,browserVersion,localInputToIso};\n})()';
  safeWorkerSource(code);
  return code;
}
