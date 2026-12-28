import {open,readFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import assert from 'node:assert/strict';
import {editionFiles,type Edition} from './desk-origin/version.ts';
import {identity} from './desk-study.ts';
import {matrix,review,type Row} from './desk-contention/matrix.ts';
import {run} from './desk-contention/io.ts';
const file='eval/results/desk-contention.ndjson';
const sha=(x:string|Buffer)=>hash('sha256',x);
export async function lock(edition:Edition='current'){
  const files=['specs/003-operator-followup/contention.md','scripts/desk-contention.ts',
    'scripts/desk-contention/matrix.ts','scripts/desk-contention/io.ts','test/desk-contention.test.ts','e2e/desk-contention.test.ts'];
  const fingerprint=await editionFiles(files,edition);
  return sha(JSON.stringify([(await identity(edition)).digest,fingerprint,matrix(false)]));
}
const line=(x:unknown)=>JSON.stringify(x)+'\n';
function header(digest:string,short:boolean){
  assert.match(digest,/^[a-f0-9]{64}$/);
  return line({study:'update-order.v1',short,digest});
}
function end(prefix:string,short:boolean){
  const checks=Array.from({length:short?1:5},()=>({items:short?32:96,events:short?128:384,closed:0}));
  return {digest:sha(prefix),checks};
}
export function serialize(rows:Row[],signature:string,short:boolean){
  const body=header(signature,short)+rows.map(line).join('');
  return body+line(end(body,short));
}
export function parse(bytes:string,signature:string,short:boolean){
  const entries=bytes.split('\n');
  assert.equal(entries.length,matrix(short).length+3);
  const rows=entries.slice(1,-2).map(x=>JSON.parse(x)) as Row[];
  assert.equal(sha(bytes),sha(serialize(rows,signature,short)));
  return review(rows,short);
}
async function capture(digest:string){
  const out=await open(file,'wx',0o600);
  let text='';
  async function emit(s:string){await out.writeFile(s,'utf8');await out.sync();text+=s}
  try{
    await emit(header(digest,false));
    const rows:Row[]=[];
    const checks=await run(false,async r=>{rows.push(r);await emit(line(r));if(rows.length%32===0)console.log(rows.length,'items')});
    review(rows,false);
    const footer=end(text,false);
    assert.deepEqual(checks,footer.checks);assert.equal(await lock(),digest);
    await emit(line(footer));
  }finally{await out.close()}
}
if(import.meta.main){
  const option=process.argv[2]!;
  assert.ok(process.argv.length===3&&['--record','--trial','--repeat','--check'].includes(option));
  const edition=option==='--check'?'original':'current';
  const fingerprint=await lock(edition);
  if(option==='--record')await capture(fingerprint);
  const trial=option==='--trial';
  const transient=trial||option==='--repeat';
  const rows:Row[]=[];
  if(transient)await run(trial,async r=>{rows.push(r)});
  const text=transient?serialize(rows,fingerprint,trial):await readFile(file,'utf8');
  const {byPair,...all}=parse(text,fingerprint,trial);
  assert.equal(await lock(edition),fingerprint);
  console.log(fingerprint,sha(text));console.log(JSON.stringify({all,byPair}));
}
