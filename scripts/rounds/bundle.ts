import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';

const load=(name:string)=>readFile('scripts/rounds/'+name,'utf8');

export async function roundModule(){
  const parts=await Promise.all(['screen','intake','week','queue','practice','archive','reader','allocation','coverage','missing','plan','workbench'].map(async name=>{
    const text=(await load(name+'.js')).replace("import {scanStore,compareRound} from './screen.js';",'')
      .replace("import {reviewWeek} from './week.js';",'');
    assert.doesNotMatch(text,/^import\b/m);
    return text.replace(/^export function /gm,'function ').replace(/^export async function /gm,'async function ');
  }));
  const sheet=JSON.stringify(await load('sheet.html'));
  const style=JSON.stringify(await load('sheet.css')+'\n'+await load('reader.css'));
  return [
    '// Built from scripts/rounds. Share the active workbench receipt map and existing file format.',
    "import * as csv from '/daily-csv.js';",
    "import * as intake from '/intake.js';",
    "import * as runtime from '/runtime-ui.js';",
    "import * as receipts from '/receipts.js';",
    "import {fileText} from '/input-format.js';",
    "import {outcomeLabels} from '/business-view.js';",
    '(()=>{',...parts,'attachRounds('+sheet+','+style+',',
    '{csv,intake,runtime,receipts,inspectReport,reviewDirection,fileText,outcomeLabels,request:roundRequest(fetch)});',
    '})();',''
  ].join('\n');
}
