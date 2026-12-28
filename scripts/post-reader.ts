import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {reviewExample} from './round-reader.ts';
import {readPrior,readLater} from './recheck/files.js';

const load=(path:string)=>readFile(path,'utf8');
const part=(file:string)=>load('scripts/recheck/'+file);
const encode=(x:unknown)=>JSON.stringify(x).replaceAll('<','\\u003c');
const sri=(code:string)=>hash('sha256',code,'base64');
const pin='2b377c8a4ebc095627a929438aae69ff60098e6f6909e7ae7779a233303002aa';

// Reuse the original, pinned workbench download for the second SKU, not an
// invented report or an actual operator's uploaded file.
export async function exercise(sample?:string){
  const daily=sample??await load('examples/store-after.csv');
  assert.equal(hash('sha256',daily),pin);
  const {text}=await reviewExample();
  const report=JSON.stringify(JSON.parse(text).data.rows[1].report);
  const ref=readPrior(report);
  assert.equal(ref.synthetic,true);assert.equal(ref.skuId,'保温壶-02');
  readLater(daily,ref);
  return {report,daily};
}

async function core(){
  const code=(await Promise.all(['sales','files','display','editor'].map(f=>part(f+'.js'))))
    .join('\n').replace(/^import .+;$/gm,'').replace(/^export /gm,'');
  assert.doesNotMatch(code,/\bimport\s+\{|\.innerHTML|\bfetch\s*\(|localStorage|sessionStorage|\beval\s*\(/);
  return code;
}
export async function postModule(){
  const script=[
    "import {parseUniqueJson} from '/input-format.js';",
    '(()=>{','const {parseCsv,dailyCsvScopes}=csv;',await core(),await part('live.js'),
    'attachRecheck(reportSource,'+encode(await exercise())+','+encode(await part('panel.css'))+');',
    '})();',''
  ].join('\n');
  assert.doesNotMatch(script,/\.innerHTML|method:\s*['"]POST|localStorage|sessionStorage/);
  return script;
}
export async function salesReader(){
  const body=await part('page.html');
  const css=await part('page.css')+'\n'+await part('panel.css');
  const script=[
    'const {parseCsv,dailyCsvScopes}=(()=>{',(await load('web/daily-csv.js')).replace(/^export /gm,''),
    'return {parseCsv,dailyCsvScopes};})();',
    'const {parseUniqueJson,fileText}=(()=>{',(await load('src/runtime/input-format.ts')).replace(/^export /gm,''),
    'return {parseUniqueJson,fileText};})();',
    await load('scripts/direction/signal.js'),await load('scripts/direction/artifact.js'),
    '(()=>{',await core(),
    'salesEditor(document.getElementById("sales-review"),'+encode(await exercise())+');',
    '})();'
  ].join('\n');
  assert.doesNotMatch(script,/<\/script|\.innerHTML|\bfetch\s*\(|\bimport\s+\{|localStorage|sessionStorage/);
  assert.doesNotMatch(css,/<\/style|url\(|@import/);
  return body.replace('%%STYLE%%',()=>css).replace('%%CODE%%',()=>script)
    .replace('%%SCRIPT_HASH%%',sri(script)).replace('%%STYLE_HASH%%',sri(css));
}
if(import.meta.main){
  const mode=process.argv[2];
  assert.ok(process.argv.length===3&&['--check','--build'].includes(mode!));
  const target='offline/sales-review.html',reader=await salesReader();
  if(mode==='--build')await writeFile(target,reader);
  assert.equal(hash('sha256',await load(target)),hash('sha256',reader));
  assert.ok((await load('scripts/followup/ui/bridge.js')).includes(await postModule()));
  console.log(target,Buffer.byteLength(reader),hash('sha256',reader));
}
