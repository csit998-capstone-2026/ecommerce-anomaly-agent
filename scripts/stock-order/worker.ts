import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import {engineBundle} from '../standalone/build.ts';
import {safeWorkerSource} from '../local-update/build.ts';
const same=(s:string,t:string)=>assert.equal(hash('sha256',s),hash('sha256',t));
const text=(file:string)=>readFile(file,'utf8');

// This is an optional worker, not a change to the normal agent or revision
// entry point. Store only the new export list and event handler in the page.
export async function stockWorker(core:string,common:string,entry:string){
  const {source,files}=await engineBundle('scripts/standalone/session.js');
  same(core,"'use strict';\nconst agent="+source+';\n');
  same(entry,await text('scripts/standalone/worker.js'));
  const use=(file:string,method:string)=>{
    const index=files.indexOf(file);
    assert.ok(index>=0&&core.includes('// '+file+'\nconst part'+index+'='));
    const begin=core.indexOf('// '+file+'\nconst part'+index+'=');
    const part=core.slice(begin,core.indexOf('\n})();',begin));
    assert.ok(/\nreturn \{[a-zA-Z0-9_$,]+\};$/.test(part));
    assert.ok(part.slice(part.lastIndexOf('return {')+8,-2).split(',').includes(method));
    return method+':part'+index+'.'+method;
  };
  const expose='return {'+[
    use('src/agent/diagnose.ts','diagnoseWithTools'),use('src/runtime/business-state.ts','businessOutcome'),
    use('src/runtime/input-format.ts','fileText'),use('scripts/standalone/report.js','reopen')
  ].join(',')+'};\n})();\n';
  const ending='return part'+(files.length-1)+';\n})();\n';
  assert.ok(core.endsWith(ending));
  const cut=core.length-ending.length;
  const branches=(await text('scripts/stock-order/branches.js')).replace(/^export (?=(?:async )?function )/gm,'');
  const controller=branches+'\nconst work={perform:m=>reviewStock({...agent,buildSupplementPlan:revisionAPI.buildSupplementPlan},m)};\n'+
    entry.slice(entry.indexOf('\n')+1);
  safeWorkerSource(core.slice(0,cut)+expose+common+controller);
  return {cut,expose,controller};
}
