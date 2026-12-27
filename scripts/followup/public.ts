import {readFile} from 'node:fs/promises';

const routes=new Map([
  ['/followup','index.html'],['/followup/app.js','app.js'],['/followup/rules.js','rules.js'],
  ['/followup/views.js','views.js'],['/followup/transport.js','transport.js'],
  ['/followup/desk.css','desk.css'],['/followup/bridge.js','bridge.js'],['/followup/shared.css','shared.css'],
]);
const media={html:'text/html',css:'text/css',js:'text/javascript'};
const workbench=new URL('../../web/index.html',import.meta.url);
export function deskPage(target:string){
  return target==='/'||target==='/index.html'||routes.has(target);
}
export async function content(target:string){
  const asset=routes.get(target);
  if(!asset){
    if(!deskPage(target))throw Error();
    const page=await readFile(workbench,'utf8');
    if(page.split('</head>').length!==2)throw Error('Unexpected workspace shell');
    const extra='<link rel="stylesheet" href="/followup/shared.css"><script type="module" src="/followup/bridge.js"></script>';
    return {type:media.html,html:page.replace('</head>',extra+'</head>')};
  }
  const type=media[asset.split('.').pop() as keyof typeof media];
  const html=await readFile(new URL('./ui/'+asset,import.meta.url),'utf8');
  return {type,html};
}
