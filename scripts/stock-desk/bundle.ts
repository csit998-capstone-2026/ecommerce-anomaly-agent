import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {workerParts} from '../standalone/parts.ts';
import {workerSource} from '../standalone-site.ts';
import {safeWorkerSource,updateBundle} from '../local-update/build.ts';
import {walkSymbols} from '../decision-replay/bundle.ts';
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
  const {cut,expose,handler}=await workerParts(core,entry,[...walkSymbols,
    ['web/daily-csv.js','parseCsv'],['web/daily-csv.js','metricValue'],['src/runtime/input-format.ts','parseUniqueJson']]);
  const contract=await raw('stock-desk/contract.js');
  const code=core.slice(0,cut)+expose+common+
    [await raw('stock-order/branches.js'),await raw('local-update/daily.js'),contract.slice(0,contract.indexOf('// Convert strictly')),
      await raw('decision-replay/walk.js'),
      "const work={perform:m=>m.type==='walk'?walkReport(agent,m):deskCheck({...agent,...revisionAPI,reconcile,simulateStock},m)};",
      handler].join('\n');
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
  const walk=await read('decision-replay/panel.html'),walkTheme=await read('decision-replay/display.css');
  assert.doesNotMatch(walk,/<(?:script|style|form|img|link|iframe|object|svg)|\b(?:src|href|on\w+)\s*=/i);
  assert.doesNotMatch(walkTheme,/url\s*\(|@import|<\/style/);
  const code=[
    "import {reviewSheet as nativeReview,planSheetFill as nativeFill} from '/review-sheet.js';",
    '(()=>{',client,await raw('stock-order/tree.js'),
    'const decimal=(()=>{',format,'return decimal})();',
    names,controller,await read('decision-replay/display.js'),await read('decision-replay/live.js'),
    'const worker='+encode(await inventoryWorker())+';',
    'deskWalk(reportSource,worker,'+encode(walk)+','+encode(walkTheme)+',names);',
    'attachStockDesk(reportSource,{worker,sheet:' +encode(form+sheet)+',style:'+encode(theme)+',example:'+encode({csv,version})+'});',
    '})();',''
  ].join('\n');
  assert.doesNotMatch(code,/\.innerHTML|method:\s*['"]POST|localStorage|sessionStorage|\beval\s*\(/);
  return code;
}
