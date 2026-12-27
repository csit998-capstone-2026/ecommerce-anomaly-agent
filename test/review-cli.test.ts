import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir,readFile,writeFile,symlink,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {labels} from '../scripts/reviewers.ts';
import {prepareForm} from '../scripts/reviews/protocol.ts';

const raw=async(path:string)=>JSON.parse(await readFile(path,'utf8'));
async function prep(t:TestContext){
  const root=await mkdtemp(join(tmpdir(),'998 labels '));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const get=(...parts:string[])=>join(root,'data/local',...parts);
  const run=(...args:string[])=>labels(args,root);
  await mkdir(join(root,'data'));
  return {root,run,get};
}
const decisions=(form:any,choice='uncertain')=>({packet:form.packet,role:form.role,batch:form.batch,final:true,
  rows:form.cases.map((r:any,i:number)=>({id:r.id,choice:i?'uncertain':choice,causes:[],keys:[],next:[]}))});
const bytes=(v:unknown)=>JSON.stringify(v,null,2);
test('R315: only one preparer may publish the same path, and inputs, predictions and method never travel together',async t=>{
  const {run,get}=await prep(t);
  const attempts=await Promise.allSettled([run('practice','source'),run('practice','source')]);
  assert.equal(attempts.filter(a=>a.status==='fulfilled').length,1);
  assert.equal(attempts.filter(a=>a.status==='rejected').length,1);
  const s=await raw(get('source','study.json'));
  const left=decisions(prepareForm(s,'A')),right=decisions(prepareForm(s,'B'));
  assert.ok(s.cases.length>=2);
  assert.match(await readFile(get('source','A.html'),'utf8'),/合成练习/);
  await writeFile(get('left.json'),bytes(left));await writeFile(get('right.json'),bytes(right));
  await run('compare','source',get('left.json'),get('right.json'),'reviews');
  const cmp=await raw(get('reviews','comparison.json'));
  assert.equal(cmp.stats.agree,s.cases.length);
  assert.ok(!(await readdir(get('reviews'))).includes('C.html'));
  assert.equal(await readFile(get('reviews','A.json'),'utf8'),bytes(left));
  await assert.rejects(run('score','source','reviews','extra',get('left.json')));
  await run('score','source','reviews','results');
  const score=await raw(get('results','scores.json'));
  assert.equal(score.independenceVerified,false);
  assert.equal(score.use,'practice');
  assert.equal(score.cases.length,left.rows.length);
  assert.ok((await readFile(get('results','results.html'),'utf8')).includes('独立性'));
  await run('check','source','reviews','results');
  const original=await readFile(get('source','A.html'));
  await writeFile(get('source','A.html'),Buffer.concat([original,Buffer.from('x')]));
  await assert.rejects(run('check','source','reviews','results'));
  await writeFile(get('source','A.html'),original);
  await writeFile(get('results','scores.json'),'{}');
  await assert.rejects(run('check','source','reviews','results'));
  await assert.rejects(run('score','source','reviews','results'));
  assert.equal(await readFile(get('results','scores.json'),'utf8'),'{}');
});
test('R315: protect raw records, handle disputes and enforce identical method inputs through the final replay',async t=>{
  const {run,root,get}=await prep(t);
  const row=await raw('data/rehearsal/gap.json');row.provenance='Private 48000011';
  const path=join(root,'input.json');
  await writeFile(path,bytes([row]));
  await run('prepare',path,'set');
  for(const file of await readdir(get('set'))){
    const value=await readFile(get('set',file),'utf8');
    assert.doesNotMatch(value,/Private 48000011/);
    assert.ok(!value.includes(row.diagnosisCase.storeId));
  }
  const s=await raw(get('set','study.json'));
  const a=get('left.json'),b=get('right.json'),c=get('decision.json');
  await writeFile(a,bytes(decisions(prepareForm(s,'A'))));
  await writeFile(b,bytes(decisions(prepareForm(s,'B'),'incomparable')));
  await assert.rejects(run('compare','set',b,a,'swapped'));
  await run('compare','set',a,b,'pair');
  const pair=await raw(get('pair','comparison.json'));
  assert.equal(pair.disputes.length,1);
  assert.match(await readFile(get('pair','C.html'),'utf8'),/离线复核 · C/);
  await assert.rejects(run('score','set','pair','out'));
  assert.ok(!(await readdir(get())).includes('out'));
  await writeFile(c,bytes(decisions(prepareForm(s,'C',pair))));
  await run('score','set','pair','out',c);
  assert.equal(await readFile(get('out','C.json'),'utf8'),await readFile(c,'utf8'));
  await run('check','set','pair','out');
  assert.equal((await raw(get('out','consensus.json')))[0].choice,'uncertain');
  await writeFile(get('pair','A.json'),'{}');
  await assert.rejects(run('check','set','pair','out'));
});
test('R301/R315: malformed input, output escapes, symlinks and incomplete batches fail before scoring',async t=>{
  const {run,get,root}=await prep(t);
  for(const target of ['../new','folder/x','.','/tmp/invalid','bad name'])await assert.rejects(run('practice',target));
  const input=join(root,'input.json');
  for(const text of [Buffer.from([0xff]),'[{"a":1,"\\u0061":1}]','{}','[{"gold":"price"}]']){
    await writeFile(input,text);
    await assert.rejects(run('prepare',input,'bad'));
  }
  await mkdir(get(),{recursive:true});
  await symlink(root,get('trap'),'dir');
  await assert.rejects(run('practice','trap'));
  await mkdir(get('incomplete'));
  await writeFile(get('incomplete','study.json'),'{}');
  await assert.rejects(run('compare','incomplete',input,input,'bad'));
  assert.ok(!(await readdir(get())).includes('bad'));
  const alt=await prep(t);
  await symlink(root,alt.get(),'dir');
  await assert.rejects(alt.run('practice','hidden'));
  assert.ok(!(await readdir(root)).includes('hidden'));
});
