import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
import {posix} from 'node:path';
import {Script} from 'node:vm';

// A closed list of project modules. The only supported syntax is named
// imports and exported function, class or constant declarations.
const allow=new Set(['web/daily-csv.js','web/intake.js','scripts/standalone/engine.js',
  'scripts/standalone/report.js','scripts/standalone/session.js']);
function permit(folder:string,keys:string){
  for(const key of keys.split(' '))allow.add('src/'+folder+'/'+key+'.ts');
}
permit('domain','contracts validation');
permit('data','json-tools snapshot-tools');
permit('algorithms','context-budget count-ratios daily-observations funnel-timeline onset-gap order-accounting '+
  'price-threshold ranking read-routing report-budget sales-screen scheduler tool-gate verification');
permit('agent','diagnose task-executor');
permit('assistant','evidence-focus local-report');
permit('runtime','business-state completion-view continuation input-format intake measurements public-versions '+
  'publication requests sales-completion screen-review weekday-review');

const pureEquality=`function isDeepStrictEqual(a,b){
  if(Object.is(a,b))return true;
  if(typeof a!=='object'||!a||typeof b!=='object'||!b||Array.isArray(a)!==Array.isArray(b))return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&isDeepStrictEqual(a[k],b[k]));
}`;

// These boundaries leave out the filesystem loader, fixture runner, server
// crypto and DOM controls. Actual business decisions are copied unmodified.
function portable(name:string,input:string){
  let t=name.endsWith('.ts')?stripTypeScriptTypes(input):input;
  function until(text:string){
    const i=t.indexOf(text);
    assert.ok(i>=0&&i===t.lastIndexOf(text),name+' boundary '+text);
    t=t.slice(0,i);
  }
  function replace(token:RegExp,withText=''){
    const old=t;t=t.replace(token,()=>withText);assert.notEqual(t,old,name);
  }
  if(name==='src/data/json-tools.ts'){
    until('export async function loadBusinessDataset(');
    replace(/^import \{ readFile \} from 'node:fs\/promises';$/m);
  }
  if(name==='src/agent/diagnose.ts'){
    until('export async function diagnoseFixture(');
    replace(/^import \{\s*queryFixtureMetric\s*\} from '\.\.\/data\/fixtures\.ts';$/m);
  }
  if(name==='src/runtime/requests.ts'){
    until('function canonical(');
    replace(/^import \{ createHash \} from 'node:crypto';$/m);
  }
  if(name==='src/runtime/publication.ts')
    replace(/^import \{ isDeepStrictEqual \} from 'node:util';$/m,pureEquality);
  if(name==='web/intake.js'){
    until('function make(parent,');
    replace(/^import \{ preflightNote \} from '\.\/business-view\.js';$/m);
  }
  return t.replace(/[ \t]+$/gm,'').replace(/\n{3,}/g,'\n\n').trim();
}
type Spec={symbol:string;members:Set<string>};
const named=/^import\s*\{([^}]+)\}\s*from\s*'([^'\n]+)';[ \t]*$/gm;
const expose=/^export\s+(?=(?:async\s+)?(?:class|function|const)\s+([a-zA-Z_$][\w$]*))/gm;
const blocked=/<\/script|^[ \t]*(?:import|export)\s+|node:|\b(?:Buffer|process|localStorage|sessionStorage|indexedDB|document|WebSocket|XMLHttpRequest)\b|\b(?:require|fetch|eval|import|Function)\s*\(|\bglobalThis\b/im;
const sourceFile=(path:string)=>readFile(path,'utf8');
export async function engineBundle(entry:string,load:(path:string)=>Promise<string>=sourceFile){
  const done=new Map<string,Spec>(),active=new Set<string>(),blocks:string[]=[];
  async function visit(name:string):Promise<Spec>{
    assert.ok(allow.has(name),'Unregistered standalone module '+name);
    const built=done.get(name);if(built)return built;
    assert.ok(!active.has(name),'Circular standalone dependency '+name);
    active.add(name);
    let body=portable(name,await load(name));
    const definitions:string[]=[];
    for(const [,names,route] of [...body.matchAll(named)]){
      assert.match(route!,/^\.{1,2}\//);
      const dep=await visit(posix.join(posix.dirname(name),route!));
      const list=names!.split(',').map(v=>v.trim()).filter(Boolean);
      assert.ok(list.length>0&&list.every(v=>dep.members.has(v)),'Unknown exports in '+name+' from '+route);
      definitions.push('const {'+list.join(',')+'}='+dep.symbol+';');
    }
    const members=new Set<string>();
    body=body.replace(named,'').replace(expose,(_token,k:string)=>{members.add(k);return ''}).trim();
    const match=body.match(blocked);
    if(match)throw Error('Forbidden standalone construct '+name+' '+match[0]+' at '+match.index);
    const symbol='part'+done.size;
    blocks.push('// '+name+'\nconst '+symbol+'=(()=>{\n'+definitions.join('\n')+'\n'+body+
      '\nreturn {'+[...members].join(',')+'};\n})();');
    active.delete(name);
    const spec={symbol,members};done.set(name,spec);
    return spec;
  }
  const root=await visit(entry);
  const source="(()=>{\n'use strict';\n"+blocks.join('\n')+'\nreturn '+root.symbol+';\n})()';
  new Script(source,{filename:'standalone-engine.js'});
  return {files:[...done.keys()],source};
}
