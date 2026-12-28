import {lstat,mkdir,readFile,writeFile} from 'node:fs/promises';
import {hash} from 'node:crypto';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {parseUniqueJson} from '../src/runtime/input-format.ts';
import {freeze,makeStudy,prepareForm,pairAnswers,resolveLabels,validateStudy,type Study} from './reviews/protocol.ts';
import {renderReview,renderSummary} from './reviews/render.ts';
import {scoreStudy} from './reviews/score.ts';

const project=fileURLToPath(new URL('../',import.meta.url));
const encoder=(v:unknown)=>JSON.stringify(v,null,2)+'\n';
const json=(bytes:Buffer)=>parseUniqueJson(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
const required:Record<string,number>={practice:1,prepare:2,compare:4,score:3,check:3};
const usage='用法见 docs/reviewer-guide.md。支持 practice、prepare、compare、score 和 check。';
const MB=1024*1024;
type Contents=Record<string,string|Buffer>;

async function read(path:string,limit=MB){
  const stat=await lstat(path);
  if(!stat.isFile()||stat.size>limit)throw Error('需要有效的普通文件，且大小在限制内。');
  const bytes=await readFile(path);
  if(bytes.length>limit)throw Error('输入过大。');
  return bytes;
}
async function version(){
  const dependencies=['scripts/reviewers.ts','scripts/reviews/protocol.ts','scripts/reviews/score.ts',
    'scripts/reviews/render.ts','scripts/reviews/schema.js','docs/review-form/form.js','docs/review-form/template.html',
    'docs/review-form/style.css','specs/002-operator-reliability/independent-review.md','package-lock.json'];
  const files=await Promise.all(dependencies.map(async f=>[f,hash('sha256',await read(join(project,f)))]));
  return freeze({program:(await sourceSnapshot()).sourceSha256,files});
}
function checkName(name:string){
  if(typeof name!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,58}$/.test(name))throw Error('目录代号请使用字母、数字、短横线或下划线。');
}
async function folder(path:string){
  if(!(await lstat(path)).isDirectory())throw Error('目录不能是链接。');
}
function stamp(files:Contents){
  return encoder(Object.fromEntries(Object.entries(files).map(([name,content])=>[name,hash('sha256',content)])));
}
async function put(dir:string,files:Contents,methods:string){
  if(methods!==await version())throw Error('程序在操作中变化，请复核批次。');
  try{await mkdir(dir,{mode:0o700})}
  catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')throw Error('目录已存在。请保留原件，换一个新的输出代号。');throw e}
  // The completion file is written last. An interrupted publish cannot be consumed.
  for(const [name,value] of Object.entries({...files,'complete.json':stamp(files)})){
    await writeFile(join(dir,name),value,{flag:'wx',mode:0o600});
  }
}
async function verify(dir:string,expected:Contents){
  for(const [name,value] of Object.entries({...expected,'complete.json':stamp(expected)})){
    const bytes=await read(join(dir,name),256*MB);
    if(!bytes.equals(Buffer.from(value)))throw Error('文件内容与本次复核不一致。请保留原件并核对批次。');
  }
}
function forms(s:Study){
  return {'study.json':encoder(s),'A.html':renderReview(prepareForm(s,'A')),'B.html':renderReview(prepareForm(s,'B'))};
}
function compare(s:Study,a:Buffer,b:Buffer){
  const pair=pairAnswers(s,json(a),json(b));
  const files:Contents={'comparison.json':encoder(pair),'A.json':a,'B.json':b};
  if(pair.disputes.length)files['C.html']=renderReview(prepareForm(s,'C',pair));
  return {pair,files};
}

export async function labels(args:string[],base=project){
  const [action,...parts]=args;
  if(!action||!Object.hasOwn(required,action)||
    (parts.length!==required[action]&&!(action==='score'&&parts.length===4)))throw Error(usage);
  const area=join(base,'data','local');
  const dir=(name:string)=>{checkName(name);return join(area,name)};
  const load=async(name:string)=>{const path=dir(name);await folder(path);return path};
  const target=dir(action==='score'||action==='check'?parts[2]!:parts.at(-1)!);
  await folder(join(base,'data'));
  if(action==='practice'||action==='prepare'){
    try{await mkdir(area,{mode:0o700})}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
  }
  await folder(area);
  const methods=await version();
  const supplied=(arg:string)=>read(resolve(base,arg));
  if(action==='practice'||action==='prepare'){
    const raw=action==='practice'?await Promise.all(['gap','steady','timing','joint','weekday','basket']
      .map(async key=>json(await read(join(project,'data/rehearsal/'+key+'.json'))))):json(await read(resolve(base,parts[0]!),64*MB));
    const study=makeStudy(raw,methods,action==='practice'?'practice':'local');
    await put(target,forms(study),methods);
    return (action==='practice'?'合成练习。':'来源及授权需另行确认。')+
      '已准备 '+study.cases.length+' 题。请将 data/local/'+parts.at(-1)+'/ 下的 A.html 和 B.html 分别交给两位评审。';
  }
  const source=await load(parts[0]!);
  const study=validateStudy(json(await read(join(source,'study.json'),256*MB)),methods);
  await verify(source,forms(study));
  if(action==='compare'){
    const {pair,files}=compare(study,await supplied(parts[1]!),await supplied(parts[2]!));
    await put(target,files,methods);
    const n=pair.disputes.length;
    return '原始一致 '+pair.stats.agree+'/'+pair.stats.n+'。'+(n?n+' 题需独立裁决，请只转交 data/local/'+parts[3]+'/C.html。':'无需第三份裁决。');
  }
  const reviews=await load(parts[1]!);
  const {pair,files}=compare(study,await read(join(reviews,'A.json')),await read(join(reviews,'B.json')));
  await verify(reviews,files);
  const check=action==='check';
  if(check)await folder(target);
  const third=check?(pair.disputes.length?await read(join(target,'C.json')):undefined):
    parts[3]!==undefined?await supplied(parts[3]):undefined;
  if(pair.disputes.length&&!third)throw Error('存在未裁决的分歧，请提供 C 的正式文件。');
  const consensus=resolveLabels(study,pair,third?json(third):undefined);
  const result=await scoreStudy(study,consensus);
  const delivery:Contents={'consensus.json':encoder(consensus),'scores.json':encoder(result),
    'results.html':renderSummary(result,pair.stats),'protocol.json':encoder({methods,batch:study.batch,
      comparison:pair.signature,decision:third?hash('sha256',third):null})};
  if(third)delivery['C.json']=third;
  // Check the input packets again after every prediction before reporting.
  await verify(source,forms(study));
  await verify(reviews,files);
  if(check){
    await verify(target,delivery);
    if(methods!==await version())throw Error('程序在复核中变化。');
    return '重新执行了所有配对预测。输入、分歧、裁决、成绩和汇总均与交付文件一致。';
  }
  await put(target,delivery,methods);
  return (study.use==='practice'?'合成练习，不能当作真人评审结果。':'一致性不能证明真实因果。')+
    '请打开 data/local/'+parts[2]+'/results.html。';
}
if(import.meta.main){
  try{console.log(await labels(process.argv.slice(2)))}
  catch(e){
    const code=(e as NodeJS.ErrnoException).code;
    const msg=code?'文件不可用，请核对输入路径、编码和读取权限。':e instanceof Error?e.message:'请检查输入。';
    console.error('未完成。'+msg);
    process.exitCode=1;
  }
}
