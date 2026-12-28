import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {engineBundle} from './build.ts';

export type Symbols=readonly (readonly [string,string])[];
// The companion workers can only refer to named exports already present in
// the verified standalone session. Verify the entry, boundaries and exports
// before cutting the final return, leaving all module definitions intact.
export async function workerParts(core:string,entry:string,members:Symbols){
  const {source,files}=await engineBundle('scripts/standalone/session.js');
  assert.ok(core==="'use strict';\nconst agent="+source+';\n','Session program does not match');
  assert.ok(entry===await readFile('scripts/standalone/worker.js','utf8'),'Worker program does not match');
  assert.ok(members.length&&new Set(members.map(([,k])=>k)).size===members.length);
  const list=members.map(([name,key])=>{
    const n=files.indexOf(name);
    assert.ok(n>=0);
    const marker='// '+name+'\nconst part'+n+'=';
    const start=core.indexOf(marker),end=core.indexOf('\n})();',start);
    assert.ok(start>=0&&end>start&&core.lastIndexOf(marker)===start);
    const available=/\nreturn \{([a-zA-Z0-9_$,]+)\};$/.exec(core.slice(start,end));
    assert.ok(available?.[1]?.split(',').includes(key),'Missing worker export '+key);
    return key+':part'+n+'.'+key;
  });
  const ending='return part'+(files.length-1)+';\n})();\n';
  assert.ok(core.endsWith(ending));
  return {cut:core.length-ending.length,expose:'return {'+list.join(',')+'};\n})();\n',
    handler:entry.slice(entry.indexOf('\n')+1)};
}
export const commonSymbols=[
  ['src/agent/diagnose.ts','diagnoseWithTools'],['src/runtime/business-state.ts','businessOutcome'],
  ['src/runtime/input-format.ts','fileText'],['scripts/standalone/report.js','reopen']
] as const;
