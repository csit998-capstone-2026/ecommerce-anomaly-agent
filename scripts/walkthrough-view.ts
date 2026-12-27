import {hash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {applicationHash} from './browser-rehearsal.ts';

export type Frame={section?:string;title:string;text:string;image:string};
export const chapters=['经营诊断','补查复核','算法单例','配对实验'];
export const receipt='eval/results/walkthrough.json';
const local=(name:string)=>new URL('../'+name,import.meta.url);
const asset=(name:string)=>readFileSync(local('docs/walkthrough/'+name),'utf8');
const digest=(value:string|Buffer)=>hash('sha256',value);
export function assertVisible(name:string,text:string,checks:(string|RegExp)[]){
  for(const check of checks){
    if(typeof check==='string'?text.includes(check):check.test(text))continue;
    throw Error('画面「'+name+'」不符合说明，缺少 '+check);
  }
}
export function renderWalkthrough(frames:Frame[]){
  if(!frames.length)throw Error('No offline frames');
  for(const f of frames){
    if(Object.keys(f).some(k=>!['section','title','text','image'].includes(k))||
        !f.title?.trim()||!f.text?.trim()||typeof f.image!=='string'||
        !/^data:image\/(gif|png);base64,[a-zA-Z0-9+/]+={0,2}$/.test(f.image))throw Error('Invalid screenshot frame');
  }
  const js=asset('tour.js'),data=JSON.stringify(frames).replaceAll('<','\\u003c');
  return asset('template.html').replace('@@HASH@@',()=>hash('sha256',js,'base64'))
    .replace('@@STYLE@@',()=>asset('tour.css')).replace('@@JS@@',()=>js).replace('@@DATA@@',()=>data);
}
export function readTour(html:string):Frame[]{
  const key='<script type="application/json" id="frames">';
  const begin=html.indexOf(key);
  if(begin<0)throw Error('Missing frames');
  const frames:Frame[]=JSON.parse(html.slice(begin+key.length,html.indexOf('</script>',begin)));
  if(renderWalkthrough(frames)!==html)throw Error('Unexpected rendered content');
  return frames;
}
export function frameHashes(frames:Frame[]){
  return frames.map(({title,text,section,image})=>({title,section,caption:digest(text),image:digest(image)}));
}
type Read=(path:string)=>Promise<Buffer>;
export const readLocal:Read=async name=>readFile(local(name));
export async function inputs(read:Read=readLocal){
  const names=['specs/002-operator-reliability/software-tour.md','scripts/export-walkthrough.ts','scripts/walkthrough-view.ts',
    'docs/walkthrough/template.html','docs/walkthrough/tour.js','docs/walkthrough/tour.css','examples/onset-review.json',
    'eval/results/mock-v1.json','eval/results/operator-index-v6.json'];
  return {application:await applicationHash(),
    files:Object.fromEntries(await Promise.all(names.map(async f=>[f,digest(await read(f))])))};
}
export async function tourManifest(html:string,read:Read=readLocal){
  const frames=readTour(html);
  const order=[6,8,6,5].flatMap((n,i)=>Array<string>(n).fill(chapters[i]!));
  if(frames.length!==order.length||frames.some((f,i)=>f.section!==order[i]||!f.image.startsWith('data:image/png;base64,iVBORw0K')))
    throw Error('Incomplete operating or experiment sections');
  const list=frameHashes(frames);
  if(new Set(list.map(f=>f.image)).size!==frames.length)throw Error('Repeated screenshot');
  return {schema:'operator-tour-1',source:await inputs(read),frames:list,digest:digest(html)};
}
export async function checkFrames(html:string,read:Read=readLocal){
  const expected=JSON.parse((await read(receipt)).toString());
  const actual=await tourManifest(html,read);
  if(!isDeepStrictEqual(expected,actual))throw Error('Offline tour or supporting files changed');
  return actual;
}
