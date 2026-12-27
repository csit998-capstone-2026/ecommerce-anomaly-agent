import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {fileIssue} from '../src/runtime/input-format.ts';
import {acceptBusinessInput} from '../src/runtime/intake.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {readLocal} from './local-report-file.ts';
import {inputs} from './fixed-study.ts';
import {casesFor} from './market/generate.ts';
import {modes} from './immutable/controller.ts';
import {compare,type Pair} from './immutable/measure.ts';
import {compareFile,describe,formatComparison} from './immutable/compare-file.ts';

const root=new URL('../',import.meta.url);
const digest='9f72c31b616bffe6bb480c6fc95f2a912d6e47f0b8977340db1c005b89dab2f7';
export function verifiedResults(bytes:Buffer){
  assert.equal(hash('sha256',bytes),digest,'The recheck evaluation has changed');
  const study=JSON.parse(bytes.toString());
  assert.equal(study.format,'immutable-1');
  assert.equal(study.decision.pass,true);
  return study;
}
async function loadStudy(){
  const r=verifiedResults(await readFile(new URL('eval/results/fixed-recheck.json',root)));
  assert.equal(r.source.runtime,(await sourceSnapshot()).sourceSha256);
  for(const [name,expected] of Object.entries(r.source.files))
    assert.equal(hash('sha256',await readFile(new URL(name,root))),expected);
  return r;
}

export function sample(){return casesFor('confirmation',4)[10]!.input}
export async function fromFile(path:string){
  assert.ok(path&&extname(path).toLowerCase()==='.json'&&!/^[a-z]+:\/\//i.test(path));
  const raw=await readLocal(path,'input');
  assert.equal(fileIssue(raw),null);
  return acceptBusinessInput(raw);
}

type Preview={limit:number;pair:Pair}[];
export async function preview():Promise<Preview>{
  const r=await loadStudy();
  const input=sample(),four=await compare(input,4),five=await compare(input,5);
  const listed=r.groups[0].trials[0].rows.find((x:{version:string})=>x.version===versionOf(input));
  assert.deepEqual(four,listed.pair);
  assert.equal(five.project.view,five.existing.view);
  assert.equal(five.first.decision,five.existing.decision);
  assert.notEqual(five.first.view,five.existing.view);
  assert.ok(five.existing.sequence.includes('m')&&!five.first.sequence.includes('m'));
  return [{limit:4,pair:four},{limit:5,pair:five}];
}

export function formatPreview(results:Preview){
  const caption={existing:'原方案',first:'遇复查就停',last:'仅末次停',project:'有限推演'};
  const out=['固定报表复查实验 · 一张模拟日报，访客记录不全',
    '两档均暂缓判断。对照业务内容还需核对已查指标、正反证据、分数、建议和待补项。'];
  for(const {limit,pair} of results){
    out.push('','补查上限 '+limit+(limit===4?' · 主条件':' · 额外反例，不计入主实验'));
    for(const mode of modes){
      const v=pair[mode];
      const loss=[...new Set([...pair.existing.sequence].filter(k=>!v.sequence.includes(k)))].join('');
      const difference=loss?'未读'+describe(loss):v.view===pair.existing.view?'与原方案一致':'信息不同';
      out.push('  '+caption[mode]+'　'+v.sequence.length+' 次，'+v.rows+' 行　'+describe(v.sequence)+'　'+difference);
    }
    out.push('  额外检查 '+pair.project.checks+' 次，推演 '+pair.project.steps+' 步。');
  }
  out.push('','上限为 5 时，若在第一次复查时停止，会漏掉接下来的促销记录。',
    '请核实缺报后补交新版本。该实验仅适用于固定只读快照，不能用于推断实时数据的时延或准确率。');
  return out.join('\n');
}

async function verifyAnchors(){
  const r=await loadStudy(),all=await inputs();
  let count=0;
  for(const [n,g] of all.entries()){
    const group=r.groups[n];assert.equal(group.id,g.id);
    for(const trial of group.trials){
      const rows=trial.rows as {version:string;pair:Pair}[];
      const points=new Set([0,rows.length-1,rows.findIndex(x=>x.pair.project.halted!==null),
        rows.findIndex(x=>x.pair.first.view!==x.pair.existing.view)]);
      for(const i of points){
        if(i<0)continue;
        const f=g.files[i]!;
        assert.equal(f.version,rows[i]!.version);
        assert.deepEqual(await compare(f.data,trial.limit),rows[i]!.pair);
        count++;
      }
    }
  }
  await preview();
  console.log('固定报表结果与版本匹配。已按来源及预算复算 '+count+' 组对照，并核对额外反例。');
}

if(import.meta.main){
  const args=process.argv.slice(2);
  if(args.length===1&&args[0]==='--check')await verifyAnchors();
  else if(!args.length){
    try{console.log(formatPreview(await preview()))}
    catch{console.error('固定报表实验未通过核对。请运行 npm run check:fixed。');process.exitCode=1}
  }else if(args.length===2&&args[0]==='--input'&&args[1]){
    let error='报表不可用。请选择不超过 1 MiB 的单商品 UTF-8 原始 JSON 日报，不能使用链接或已导出的诊断报告。';
    try{
      const data=await fromFile(args[1]);
      error='固定报表实验版本未通过核对。请运行 npm run check:fixed。';
      await loadStudy();
      error='报表复核未通过。请使用正常工作台核实原始报表，不采用本次比较。';
      console.log(formatComparison(await compareFile(data)));
    }catch{console.error(error);process.exitCode=1}
  }else{
    console.error('用法　npm run demo:fixed　或　npm run demo:fixed -- --input 日报.json');process.exitCode=1;
  }
}
