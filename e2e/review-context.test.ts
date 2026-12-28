import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test,type TestContext} from 'node:test';
import {promisify} from 'node:util';
import {localTokenizer} from '../src/experiments/replay.ts';
import {digestOf} from '../src/runtime/requests.ts';
import {start} from './operator-service.ts';

const invoke=promisify(execFile);
const command=resolve('scripts/review-context.ts');
async function setup(t:TestContext,exact=false){
  const cwd=await mkdtemp(join(tmpdir(),'diagnosis review-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const {call,submit,finished}=await start(t,exact?{contextTokenCounter:await localTokenizer()}:{});
  const download=async(key:string)=>{
    const job=await finished((await submit(key)).data.statusUrl);
    const response=await call('/api/runs/'+job.runId+'/report');
    assert.equal(response.status,200);
    return response.data;
  };
  const report=await download('one');
  const read=(path:string)=>readFile(join(cwd,path),'utf8');
  const put=(path:string,body:unknown)=>writeFile(join(cwd,path),typeof body==='string'||Buffer.isBuffer(body)?body:JSON.stringify(body));
  const run=(...args:string[])=>invoke(process.execPath,[command,...args],{cwd,timeout:20_000});
  async function reject(...args:string[]){
    await assert.rejects(run(...args),(e:any)=>{
      assert.equal(e.code,1);
      assert.equal(e.stdout,'');
      assert.match(e.stderr,/正文|报告|文件|预算|参数|引用/);
      assert.ok(!e.stderr.includes(report.diagnosisCase.skuId));
      return true;
    });
  }
  await put('诊断报告.json',report);
  return {report,put,read,run,reject,download,cwd,call,submit,finished};
}

for(const exact of [false,true])test('R216–217: local packet round trip on real downloaded '+(exact?'tokenized':'estimated')+' report',async t=>{
  const {report,read,run,cwd}=await setup(t,exact);
  const {stdout}=await run('pack','诊断报告.json','复核.json');
  const packet=JSON.parse(await read('复核.json'));
  assert.equal(packet.format,'evidence-review-v1');
  assert.equal(packet.style,'mixed');
  assert.equal(packet.tokenizer,'cl100k_base');
  assert.equal(packet.runId,report.runId);
  assert.equal(packet.inputVersion,report.inputVersion);
  assert.equal(packet.reportDigest,digestOf(report));
  assert.equal(packet.budget,512);
  assert.equal((await localTokenizer())(packet.body),packet.tokens);
  assert.ok(packet.tokens<=512&&packet.facts>0);
  assert.equal(packet.facts+packet.omitted,report.evidence.length);
  assert.equal(packet.exact,true);
  const facts=JSON.parse(packet.body).facts;
  assert.equal(facts.length,packet.facts);
  const check=await run('verify','诊断报告.json','复核.json');
  const withIds=await run('verify','诊断报告.json','复核.json','映射.json');
  const recovered=JSON.parse(await read('映射.json'));
  assert.equal(recovered.reportDigest,packet.reportDigest);
  assert.equal(recovered.references.length,facts.length);
  for(const [i,row] of recovered.references.entries()){
    const e=report.evidence.find((x:any)=>x.evidenceId===row.evidenceId);
    assert.equal(e.explanation,facts[i].text);
    assert.deepEqual(row.observationIds.toSorted(),e.observationIds.toSorted());
    for(const output of [stdout,check.stdout,withIds.stdout]){
      assert.match(output,/Token/);
      assert.ok(!output.includes(e.explanation)&&!output.includes(e.observationIds[0]));
    }
  }
  if(process.platform!=='win32')for(const path of ['复核.json','映射.json'])
    assert.equal((await stat(join(cwd,path))).mode&0o077,0);
});

test('R216–217: refuse overwrites, task swaps, altered costs, edited evidence and reordered bodies',async t=>{
  const {report,run,read,put,reject,download}=await setup(t);
  const pack=['pack','诊断报告.json','packet.json','1024','ordinal'];
  await run(...pack);
  const original=await read('packet.json');
  const packet=JSON.parse(original);
  assert.equal(packet.style,'ordinal');
  assert.equal(packet.budget,1024);
  await reject(...pack);
  await reject('verify','诊断报告.json','packet.json','诊断报告.json');
  assert.equal(await read('packet.json'),original);
  assert.deepEqual(JSON.parse(await read('诊断报告.json')),report);
  const other=await download('two');
  assert.equal(report.inputVersion,other.inputVersion);
  assert.notEqual(report.runId,other.runId);
  await put('other.json',other);
  await reject('verify','other.json','packet.json');
  const body=JSON.parse(packet.body);
  assert.ok(body.facts.length>1);
  body.facts.reverse();
  for(const delta of [{body:JSON.stringify(body)},{tokens:packet.tokens-1},{inputVersion:'0'.repeat(64)},{extra:1}]){
    await put('bad.json',{...packet,...delta});
    await reject('verify','诊断报告.json','bad.json','out.json');
    await assert.rejects(read('out.json'),{code:'ENOENT'});
  }
  report.evidence[0].explanation+=' changed';
  await put('modified.json',report);
  await reject('verify','modified.json','packet.json');
  await reject('pack','modified.json','bad-report.json');
});

test('R216–217: simultaneous exports keep one intact file, real missing-evidence reports stay empty',async t=>{
  const {reject,run,read,call,submit,finished,put}=await setup(t,true);
  const exports=await Promise.allSettled(['range','mixed'].map(style=>
    run('pack','诊断报告.json','shared.json','512',style)));
  assert.equal(exports.filter(r=>r.status==='fulfilled').length,1);
  const loser=exports.find(r=>r.status==='rejected');
  assert.match(loser!.reason.stderr,/已存在/);
  await run('verify','诊断报告.json','shared.json');
  for(const sample of ['01','03','04','05','06']){
    const data=(await call('/api/datasets/samples/'+sample)).data;
    const job=await finished((await submit('demo-'+sample,data)).data.statusUrl);
    const report=(await call('/api/runs/'+job.runId+'/report')).data;
    const path='demo-'+sample+'.json';
    await put('next.json',report);
    if(sample==='04'){
      assert.equal(report.evidence.length,0);
      await reject('pack','next.json',path);
      await assert.rejects(read(path),{code:'ENOENT'});
    }else{
      await run('pack','next.json',path,'8192',sample==='03'?'raw':'range');
      assert.equal(JSON.parse(await read(path)).omitted,0);
      await run('verify','next.json',path);
    }
  }
});

test('R216–217: reject ambiguous, malformed, oversize, no-evidence or unusably small inputs before writing',async t=>{
  const {report,read,put,reject}=await setup(t);
  for(const args of [['1'],['-10'],['0128'],['128','pointer'],['512','mixed','ignored']])
    await reject('pack','诊断报告.json','out.json',...args);
  for(const bad of ['{"x":2,"\\u0078":3}',Buffer.from([0xff,0xfe]),' '.repeat(16*1024*1024+1),
    {...report,evidence:[]},{...report,inputVersion:null},{...report,runId:'run-x'}]){
    await put('bad.json',bad);
    await reject('pack','bad.json','out.json');
  }
  await assert.rejects(read('out.json'),{code:'ENOENT'});
});
