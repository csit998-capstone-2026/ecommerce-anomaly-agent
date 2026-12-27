import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,writeFile,stat,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test,type TestContext} from 'node:test';
import {promisify} from 'node:util';
import {getEncoding} from 'js-tiktoken';
import {start} from './operator-service.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {digestOf} from '../src/runtime/requests.ts';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {casesFor} from '../scripts/market/generate.ts';
import {rotate} from '../scripts/source-sequence/study.ts';
import {inspect} from '../scripts/source-sequence/codec.ts';
import {tape} from '../scripts/value-prompt/format.ts';
import {auditText} from '../scripts/value-prompt/read.ts';

const command=resolve('scripts/review-values.ts');
const exec=promisify(execFile);
async function setup(t:TestContext,exact:boolean){
  const dir=await mkdtemp(join(tmpdir(),'local value review-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const {call,submit,finished}=await start(t,exact?{contextTokenCounter:await localTokenizer()}:{});
  const get=async(key:string,input?:any)=>{
    const done=await finished((await submit(key,input)).data.statusUrl);
    const r=await call('/api/runs/'+done.runId+'/report');
    assert.equal(r.status,200);
    return r.data;
  };
  const report=await get('one');
  const path=(file:string)=>join(dir,file);
  const put=(file:string,v:unknown)=>writeFile(path(file),typeof v==='string'?v:JSON.stringify(v));
  const read=(file:string)=>readFile(path(file),'utf8');
  await put('原始报告.json',report);
  const run=(...args:string[])=>exec(process.execPath,[command,...args],{cwd:dir,timeout:30000});
  async function reject(args:string[],reason:RegExp){
    await assert.rejects(run(...args),(e:any)=>{
      assert.equal(e.code,1);assert.equal(e.stdout,'');assert.match(e.stderr,reason);
      assert.doesNotMatch(e.stderr,/node_modules| at |private_field/);
      for(const s of [dir,report.runId,report.diagnosisCase.skuId])assert.ok(!e.stderr.includes(s));
      return true;
    });
  }
  return {report,dir,call,path,put,get,read,run,reject};
}

const pack=['pack','原始报告.json','材料.json'];
const verify=['verify','原始报告.json','材料.json'];
for(const exact of [true,false])test('R608–610: local numeric claims follow a real '+(exact?'tokenized':'default')+' HTTP download',async t=>{
  const {report,dir,read,path,run,call}=await setup(t,exact);
  const before=(await call('/api/runs/'+report.runId+'/report')).data;
  const {stdout}=await run(...pack,...exact?[]:['1','1536','250','o200k_base']);
  assert.match(stdout,/经营数据/);
  const file=JSON.parse(await read('材料.json'));
  const {checksum,...contents}=file;
  assert.equal(file.format,'value-review-v1');assert.equal(file.runId,report.runId);
  assert.equal(file.reportDigest,digestOf(report));assert.equal(file.inputVersion,report.inputVersion);
  assert.equal(checksum,digestOf(contents));
  assert.equal(file.question,exact?2:1);assert.equal(file.limit,exact?1024:1536);
  assert.equal(file.reserved,exact?192:250);
  assert.equal(file.tokenizer,exact?'cl100k_base':'o200k_base');
  assert.equal(file.tokens,getEncoding(file.tokenizer).encode(file.body,[],[]).length);
  assert.ok(file.tokens+file.reserved<=file.limit);
  const check=auditText(tape(report,file.question-1),file.body);
  assert.ok(check.points.length>1);assert.equal(check.points.length,file.rows);
  if(exact){assert.equal(file.tokens,680);assert.equal(file.rows,46);assert.equal(check.ids.length,3)}
  const confirmed=await run(...verify,'本机复核.html');
  assert.match(confirmed.stdout,/已核对/);
  const page=await read('本机复核.html');
  assert.match(page,/Content-Security-Policy/);
  assert.ok(page.includes(JSON.parse(file.body).question));
  for(const id of check.ids)assert.ok(page.includes(id));
  for(const s of [report.diagnosisCase.skuId,report.runId,report.observations[0].observationId])
    for(const text of [stdout,confirmed.stdout,page,file.body])assert.ok(!text.includes(s));
  if(process.platform!=='win32')for(const name of ['材料.json','本机复核.html'])
    assert.equal((await stat(path(name))).mode&0o077,0);
  assert.deepEqual((await readdir(dir)).sort(),['原始报告.json','本机复核.html','材料.json'].sort());
  assert.deepEqual((await call('/api/runs/'+report.runId+'/report')).data,before);
});

test('R608: do not accept another run, same output under a different allowance or rehashed wrong numbers',async t=>{
  const {run,put,get,read,reject,report}=await setup(t,true);
  await run(...pack);
  const before=await read('材料.json');
  const original=JSON.parse(before);
  await reject(pack,/已存在/);
  await reject([...verify,'原始报告.json'],/已存在/);
  assert.deepEqual(JSON.parse(await read('原始报告.json')),report);
  assert.equal(await read('材料.json'),before);
  await put('其他.json',await get('two'));
  await reject(['verify','其他.json','材料.json'],/来源/);
  const {checksum,...contents}=original;
  const wrong=JSON.parse(contents.body);wrong.values[0][4][0]=9000000;
  const altered={...contents,body:JSON.stringify(wrong)};
  for(const change of [{tokens:0},{reserved:191},{limit:1025},{question:1},{tokenizer:'o200k_base'},
    {runId:'private_field'},{...altered,checksum:digestOf(altered)}]){
    await put('材料.json',{...original,...change});
    await reject(verify,/不一致/);
  }
  await put('材料.json','{"private_field":1,"private_field":2}');
  await reject(verify,/文件/);
});
test('R608: a tight allowance cannot produce a misleading partial export',async t=>{
  const {dir,reject}=await setup(t,true);
  for(const params of [['2','256','192'],['2','1000','1000']])await reject([...pack,...params],/不足/);
  for(const params of [['02'],['7'],['2','1e3'],['2','1024','1025'],['2','1024','1','private_field']])
    await reject([...pack,...params],/参数/);
  assert.deepEqual(await readdir(dir),['原始报告.json']);
});

test('R593: screening and an empty cause record have distinct no-export guidance',async t=>{
  const {call,get,put,dir,reject}=await setup(t,true);
  const steady=await get('normal',(await call('/api/datasets/examples/steady')).data);
  assert.equal(steady.verification.screening?.outcome,'normal');
  await put('原始报告.json',steady);
  await reject(pack,/未进入原因判断/);
  const empty=await get('empty',(await call('/api/datasets/samples/04')).data);
  assert.equal(empty.evidence.length,0);
  await put('原始报告.json',empty);
  await reject(pack,/没有可引用证据/);
  assert.deepEqual(await readdir(dir),['原始报告.json']);
});

test('R617/R626: actual export, adaptive source format, read-only browser and wrong-source refusal',async t=>{
  const {put,get,path,run,read,reject}=await setup(t,true);
  const raw=casesFor('confirmation',0).find(o=>o.truth.scenario==='visits')!.input;
  const report=await get('alternating',rotate(raw,0,'alternate'));
  await put('原始报告.json',report);
  await run(...pack,'1');await run(...verify);
  const old=JSON.parse(await read('材料.json'));
  const command=['adapt','原始报告.json','更新.json','1'];
  await run(...command);await reject(command,/已存在/);
  const next=JSON.parse(await read('更新.json'));
  assert.equal(next.format,'value-review-v2');assert.equal(JSON.parse(next.body).layout,'cycle');
  assert.equal(next.tokens,570);assert.equal(next.retained,2);
  assert.equal(old.retained,1);assert.equal(next.reportDigest,old.reportDigest);
  const q=tape(report,0);
  assert.equal(inspect(q,next.body).points.length,next.rows);
  const args=['verify','原始报告.json','更新.json'];
  await run(...args,'双项.html');
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const p=await browser.newPage();
  const address=pathToFileURL(path('双项.html')).href;
  const errors:string[]=[];
  p.on('request',r=>{if(r.url()!==address)errors.push(r.url())});
  p.on('pageerror',r=>errors.push(r.message));
  await p.goto(address);
  assert.equal(await p.locator('#filters').isVisible(),false);
  assert.equal(await p.locator('#origin').isVisible(),false);
  assert.equal(await p.locator('#facts button').count(),2);
  assert.match(await p.locator('#used').innerText(),/循环/);
  assert.equal(await p.locator('#body').textContent(),next.body);
  assert.deepEqual(errors,[]);
  const {checksum,...contents}=next;
  const body=JSON.parse(next.body);body.values[0][2][0]=44;
  const wrong={...contents,body:JSON.stringify(body)};
  for(const delta of [{format:'value-review-v1'},{...wrong,checksum:digestOf(wrong)},{extra:'private_field'}]){
    await put('更新.json',{...next,...delta});
    await reject(args,/不一致/);
  }
  await run(...verify);
});
