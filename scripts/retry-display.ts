import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';

const pins={
  'confirmation.json':'00022754f1cdbef1553bc4e0f5bb235c14043fb94288fafb0415c04750bc4420',
  'confirmation.ndjson':'3133ca158a97b6d30306ecf1975c07a0162e9685c45b402d68605cbe753765c8',
  'development.json':'c63e464748a1bd7711527bd511dbcd646d84cb079fbeed2fb700ba2736e87abf',
  'development.ndjson':'3473d1c5aa8d4c6191d01aac145b6a2e4017410358afdf2456eb2a8e49ee80f3',
  'legacy.json':'1306fda961d973a4f1935fc548c8db8d5deb8266a5f51e956076a0a87d35cff6',
  'legacy.ndjson':'99f82a8ef12a156008f8813ee5b20257ca8e134449d0c6c156acd4ea6c48e87e',
  'plan.json':'ca9ac48978fd02920dafb04af13c806da3307a8fa8f7d394d6deca46418071da',
};
const sri=(s:string)=>hash('sha256',s,'base64');
const digest=(s:string|Buffer)=>hash('sha256',s);
const load=(name:string)=>readFile('scripts/retry-budget/'+name,'utf8');
const json=(value:unknown)=>JSON.stringify(value).replaceAll('<','\\u003c');

export async function experimentData(read:(name:string)=>Promise<Buffer>=path=>readFile(path)){
  const files=new Map<string,Buffer>();
  for(const [name,pin] of Object.entries(pins)){
    const bytes=await read('eval/results/retry-'+name);
    assert.equal(digest(bytes),pin,name);
    files.set(name,bytes);
  }
  return Object.fromEntries(['confirmation','development','legacy'].map(k=>{
    const data=JSON.parse(files.get(k+'.json')!.toString('utf8'));
    assert.equal(data.batch,k);assert.equal(data.plan,pins['plan.json']);
    assert.equal(data.raw,digest(files.get(k+'.ndjson')!));
    return [k,data];
  }));
}

export async function chooserSource(){
  const router=await readFile('src/algorithms/read-routing.ts','utf8');
  const a=router.indexOf('function checkPaths('),b=router.indexOf('interface Attempt ');
  assert.ok(a>0&&b>a);
  const controller=stripTypeScriptTypes(router.slice(a,b).replace('export function','function'))
    .split('\n').map(line=>line.trimEnd()).join('\n').trim();
  assert.match(controller,/function planRead/);
  return [controller,(await load('choice.js')).replace(/^export /gm,''),await load('example.js')].join('\n');
}
async function assets(){
  const code=[await chooserSource(),await load('view.js'),'const batches='+json(await experimentData())+';'].join('\n');
  const style=await load('view.css');
  assert.doesNotMatch(code,/<\/script|\bimport\s|\.innerHTML|\beval\s*\(|\bfetch\s*\(/i);
  assert.doesNotMatch(style,/<\/style|@import|url\(/i);
  return {code,style};
}
export async function retryModule(){
  const {code,style}=await assets();
  return ['(()=>{',code,await load('live.js'),'setupRetry('+json(style)+');','})();',''].join('\n');
}
export async function renderRetry(){
  const {code,style}=await assets();
  const body=[code,'mountRetry(document.getElementById("retry-lab"),batches);'].join('\n');
  const css=await load('page.css')+'\n'+style;
  return (await load('reader.html')).replace('%%CSS_HASH%%',sri(css)).replace('%%SCRIPT_HASH%%',sri(body))
    .replace('%%STYLES%%',()=>css).replace('%%CODE%%',()=>body);
}
if(import.meta.main){
  const mode=process.argv[2],file='offline/retry-review.html';
  assert.ok(process.argv.length===3&&['--build','--check'].includes(mode!));
  const html=await renderRetry();
  if(mode==='--build')await writeFile(file,html);
  assert.equal(digest(await readFile(file)),digest(html),file);
  assert.ok((await readFile('scripts/followup/ui/bridge.js','utf8')).includes(await retryModule()),'regenerate with node scripts/direction-display.ts --build');
  console.log(file,Buffer.byteLength(html),digest(html));
}
