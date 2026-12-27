import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import * as csv from '../web/daily-csv.js';
import * as intake from '../web/intake.js';
import {outcomeLabels} from '../web/business-view.js';
import {reviewDirection} from './direction/signal.js';
import {inspectReport} from './direction/artifact.js';
import {reviewWeek} from './rounds/week.js';
import {roundFiles} from './rounds/archive.js';
import {practiceRound} from './rounds/practice.js';
const files=roundFiles({inspectReport,reviewDirection,reviewWeek,csv,intake});
const pin='1e21184614edd8c7cd14578665f9454622d0b2b30fb85f37207d046322fb3792';
const hex=(s:string)=>hash('sha256',s);
const sri=(s:string)=>hash('sha256',s,'base64');
const load=(p:string)=>readFile(p,'utf8');
const part=(name:string)=>load('scripts/rounds/'+name);
export async function reviewExample(sample?:string){
  const text=sample??await load('examples/saved-round.json');
  assert.equal(hex(text),pin);
  const doc=await files.decode(text);
  assert.equal(doc.synthetic,true);assert.equal(doc.rows.length,5);assert.equal(doc.selected,5);
  assert.equal(doc.source,practiceRound().source.source);
  assert.deepEqual(await files.compare(doc,new File([practiceRound().text],'example.csv')),Array(5).fill('same'));
  return {doc,text};
}

// Use the exact parser, canonical input version and review functions from the workbench.
// Only this pinned synthetic example is compiled into the shareable page.
export async function renderReader(example:string){
  assert.equal(hex(example),pin);
  const css=[await part('reader-page.css'),await part('reader.css')].join('\n');
  const parse=(await load('web/daily-csv.js')).replace(/^export /gm,'');
  const helpers=await load('web/intake.js');
  const from=helpers.indexOf('function normalized('),to=helpers.indexOf('export async function preflightMatches');
  assert.ok(from>0&&to>from);
  const normalized=helpers.slice(from,to).replace(/^export /gm,'');
  const sample=JSON.stringify(example).replaceAll('<','\\u003c');
  const script=[
    'const csv=(()=>{',parse,
    'return {METRIC_UNITS,buildDatasetFromDailyCsv,dailyCaseId};})();',
    'const intake=(()=>{',normalized,'return {browserVersion};})();',
    await load('scripts/direction/signal.js'),await load('scripts/direction/artifact.js'),
    await part('week.js'),await part('archive.js'),await part('reader.js'),
    'const files=roundFiles({inspectReport,reviewDirection,reviewWeek,csv,intake});',
    'createRoundReader(document.getElementById("round-saved"),files,{outcomeLabels:'+JSON.stringify(outcomeLabels)+',sample:'+sample+'});'
  ].join('\n');
  assert.doesNotMatch(script,/<\/script|\bimport\s|\bfetch\s*\(|\.innerHTML|\beval\s*\(/i);
  assert.doesNotMatch(css,/<\/style|@import|url\(/i);
  return (await part('reader.html')).replace('%%SCRIPT_HASH%%',sri(script)).replace('%%CSS_HASH%%',sri(css))
    .replace('%%STYLES%%',()=>css).replace('%%CODE%%',()=>script);
}
if(import.meta.main){
  const option=process.argv[2];
  assert.ok(process.argv.length===3&&['--check','--build'].includes(option!));
  const {text}=await reviewExample(),html=await renderReader(text);
  const path='offline/round-review.html';
  if(option==='--build')await writeFile(path,html);
  assert.equal(hex(await load(path)),hex(html),path);
  console.log(path,Buffer.byteLength(html),hex(html));
}
