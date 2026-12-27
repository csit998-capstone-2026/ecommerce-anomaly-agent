import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {engineBundle} from '../standalone/build.ts';
import {workerSource} from '../standalone-site.ts';
import {safeWorkerSource,updateBundle} from '../local-update/build.ts';
import {stockWorker} from '../stock-order/worker.ts';
import {checkedLesson} from '../local-update/lesson.ts';

const read=(file:string)=>readFile('scripts/'+file,'utf8');
const raw=async(file:string)=>(await read(file)).replace(/^export (?=(?:async )?function )/gm,'');
const encode=(x:unknown)=>JSON.stringify(x).replaceAll('<','\\u003c');
function portion(source:string,start:string,end:string){
  const i=source.indexOf(start),j=source.indexOf(end,i+start.length);
  assert.ok(i>=0&&j>i);
  return source.slice(i,j);
}
export async function inventoryWorker(){
  const entry=await read('standalone/worker.js');
  const core=(await workerSource()).slice(0,-entry.length);
  const common='const revisionAPI='+await updateBundle()+';\n';
  const {cut,expose}=await stockWorker(core,common,entry);
  const {files}=await engineBundle('scripts/standalone/session.js');
  const requirePart=(name:string,member:string)=>{
    const part=files.indexOf(name);
    assert.ok(part>=0);
    const code=portion(core,'// '+name+'\nconst part'+part+'=', '\n})();');
    const exported=code.slice(code.lastIndexOf('return {')+8,-2);
    assert.ok(exported.split(',').includes(member));
    return member+':part'+part+'.'+member;
  };
  const more=[requirePart('web/daily-csv.js','parseCsv'),requirePart('web/daily-csv.js','metricValue'),
    requirePart('src/runtime/input-format.ts','parseUniqueJson')].join(',');
  const contract=await raw('stock-desk/contract.js');
  const code=core.slice(0,cut)+expose.replace('return {','return {'+more+',')+common+
    [await raw('stock-order/branches.js'),await raw('local-update/daily.js'),contract.slice(0,contract.indexOf('// Convert strictly')),
      'const work={perform:m=>deskCheck({...agent,...revisionAPI,reconcile,simulateStock},m)};',
      entry.slice(entry.indexOf('\n')+1)].join('\n');
  safeWorkerSource(code);
  return code;
}
export async function deskModule(){
  const {csv,version}=await checkedLesson();
  const form=portion(await read('standalone/page.html'),'<details id="stock-review"','<form id="update-form"');
  const css=portion(await read('standalone/page.css'),'#stock-review{','#update-note{');
  const sheet=await read('stock-desk/panel.html');
  assert.doesNotMatch(form+sheet,/<(?:script|style|form|img|link|iframe|object|svg)|\b(?:src|href|on\w+)\s*=/i);
  const theme=css+await read('stock-desk/display.css');
  assert.doesNotMatch(theme,/url\s*\(|@import|<\/style/);
  const contract=await raw('stock-desk/contract.js');
  const client=contract.slice(0,contract.indexOf('async function deskCheck'))+
    contract.slice(contract.indexOf('// Convert strictly'));
  const local=await raw('local-update/daily.js');
  const format=portion(local,'const fields=','function reconcile(');
  const names=portion(await read('standalone/result.js'),'const names=','const kind=');
  const stock=await raw('standalone/stock.js');
  const controller=(await raw('stock-desk/live.js')).replace('    // STOCK_PANEL',
    ()=>stock.trim().split('\n').map(row=>row?'    '+row:'').join('\n'));
  assert.ok(controller.includes('function mountStock('));
  const code=[
    "import {reviewSheet as nativeReview,planSheetFill as nativeFill} from '/review-sheet.js';",
    '(()=>{',client,await raw('stock-order/tree.js'),
    'const decimal=(()=>{',format,'return decimal})();',
    names,controller,
    'attachStockDesk(reportSource,{worker:'+encode(await inventoryWorker())+
      ',sheet:'+encode(form+sheet)+',style:'+encode(theme)+',example:'+encode({csv,version})+'});',
    '})();',''
  ].join('\n');
  assert.doesNotMatch(code,/\.innerHTML|method:\s*['"]POST|localStorage|sessionStorage|\beval\s*\(/);
  return code;
}
