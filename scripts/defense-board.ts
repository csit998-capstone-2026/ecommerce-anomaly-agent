import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {operatorReview,readReviewInput} from '../src/experiments/operator-review.ts';
import {repairReview} from '../src/experiments/repair-review.ts';
import {completionReview} from '../src/experiments/completion-review.ts';
import {sourceSnapshot} from '../eval/source-snapshot.ts';
import {studyModel} from '../web/operator-review.js';

type Cell=string|number;
import {marketViews} from './market-views.ts';

export type View={
  id:string;condition:string;heading:string;scope:string;method:string;source:string;
  columns:string[];rows:Cell[][];axis:number;base:number;pick:number;lower?:boolean;max?:number;
  takeaway:string;caveat:string;details?:Cell[][];kind:string;
};
type Section={id:string;owner:string;name:string;short:string;views:View[]};
const pinned={
  'packet-study':'f8a7d2ab764f5f6bc3c367eef532d4d05ba9a1e7680b3717617273924cb955aa',
  'paired-routing-study':'53cd4f7ff6406cb951eeb7963348ffafc6f36f108bac5ba6b44cf851803613b4',
};
const percent=(change:number,total:number)=>(100*change/total).toFixed(2)+'%';
const difference=(n:number,text:string)=>n===0?'持平':(n>0?'增加 ':'减少 ')+Math.abs(n)+' '+text;

export async function boardData(read=readReviewInput){
  const files=new Map<string,Promise<Buffer>>();
  function once(path:string){
    if(!files.has(path))files.set(path,read(path));
    return files.get(path)!;
  }
  const [review,repair,completion,code]=await Promise.all([
    operatorReview(once),repairReview(once),completionReview(once),sourceSnapshot(),
  ]);
  const result=(name:string)=>once('eval/results/'+name+'.json');
  async function extra(name:keyof typeof pinned){
    const bytes=await result(name);
    // Only process paths in an exact, previously verified ledger.
    assert.equal(hash('sha256',bytes),pinned[name],name+' changed');
    const data=JSON.parse(bytes.toString());
    assert.equal(data.source.source,code.sourceSha256);
    for(const [path,digest] of Object.entries(data.source.files))
      assert.equal(hash('sha256',await once(path)),digest,path+' changed');
    return data;
  }
  const packets=await extra('packet-study'),paired=await extra('paired-routing-study');
  const sources:Record<string,string>={};
  for(const key of ['repair-study','dispatch-study','evidence-study','packet-study','routing-study',
      'paired-routing-study','operator-study-first','completion-study','operator-index-v5']){
    sources[key]=hash('sha256',await result(key));
  }
  assert.equal(sources['operator-index-v5'],'96fbf7050504e93cd86cec6f29ef82849be89309fb19ee7d0b3c2e309a8f66bc');
  const market=await marketViews(once,code.sourceSha256);
  Object.assign(sources,market.sources);
  const digest=hash('sha256',JSON.stringify(sources));
  const modules:Section[]=[
    {id:'m1',name:'调度与修复',short:'调度',owner:'Yan Zhuo',views:[]},
    {id:'m2',name:'证据预算',short:'预算',owner:'Yan Han',views:[]},
    {id:'m3',name:'工具选路',short:'选路',owner:'Zheng Sitian',views:[]},
    {id:'m4',name:'原因排序',short:'排序',owner:'Li Yiheng',views:[]},
    {id:'m5',name:'定向补查',short:'补查',owner:'Li Zhen',views:[]},
  ];
  const [m1,m2,m3,m4,m5]=modules;
  function model(n:number,key:string,id:string,source:string,method:string,base:number,pick:number,kind:string):View{
    const x=studyModel(review,n,key);
    return {id,source,condition:x.conditions[key],method,kind,base,pick,axis:x.axis,lower:x.lower,max:x.max,
      heading:x.heading,scope:x.scope,columns:x.columns,rows:x.rows,takeaway:x.takeaway,caveat:x.caveat,details:x.details};
  }
  for(const [id,condition] of Object.entries({recoverable:'单条路径暂时出错',denied:'无法安全恢复',controls:'无损对照'})){
    const group=repair.summary[id],stop=id==='denied';
    const options=[['最后统一核验','late'],['仅用索引','single'],['整体重做','restart'],['局部修复','local']];
    m1!.views.push({id,condition,source:'repair-study',kind:'受控读取故障',base:2,pick:3,axis:stop?2:5,lower:!stop,
      max:stop?group.n:undefined,heading:stop?'备选路径也不可靠时，是否停止发布？':'销量读取少了一天，需要全部重查吗？',
      scope:group.n+' 组配对条件，来自 11 份合成输入和 1 份公开输入。每组共用一次无干扰诊断作参照。',
      columns:['恢复方式','结果一致','隔离未发布','暂缓且不同','其他变化','物理读取次数','估算工作量'],
      rows:options.map(([name,key])=>[name,group[key!].matched,group[key!].isolated,group[key!].held,group[key!].wrong,group[key!].calls,group[key!].work]),
      method:'把读取和排序按依赖关系连接。逐批核对观测，失败后保留已通过的分支，只重读受影响的指标并重算下游。',
      takeaway:stop?'两路都出错或备用路径未获准，局部修复隔离了 '+group.local.isolated+' 组结果。':
        '双方都恢复了 '+group.matchedPairs+' 组。'+(group.savedCalls?'局部修复少读 '+group.savedCalls+
        ' 次，减少 '+percent(group.savedCalls,group.restart.calls)+'。':'未受损时，两种方法读取次数相同。'),
      caveat:'“结果一致”指与同一输入无干扰时的诊断吻合。其余可能是暂缓或结果变化。读取次数无法直接换算成耗时。'});
  }
  for(const key of ['current','extended']){
    const item=model(1,key,key,'dispatch-study','有任务完成就启动已就绪的分支。估计每项到末端的最长剩余耗时，优先安排更长的分支。',1,3,'本机计时与模拟延迟');
    item.scope+='。比较关键路径与同样可立即补位的策略。';
    m1!.views.push(item);
  }

  for(const key of ['32','16','64','128','512']){
    const view=model(2,key,'budget-'+key,'evidence-study','每条证据可省略、取摘要或取全文。优先让首位支持和反证同时出现，再考虑后续原因、质量与成本。',1,2,'逐条问答计数');
    view.condition='问答证据 · '+view.condition;
    view.scope+='。采用相同的本地分词器。';
    if(key==='16')view.caveat='预算过紧，三种方法都没有保留成对引用。单项反证覆盖少于类别平衡方法。';
    m2!.views.push(view);
  }
  const study=packets.results.internal.summary;
  for(const limit of [512,128,256,1024]){
    const data=study.budgets.find((x:{budget:number})=>x.budget===limit);
    const forms=[['原始编号','raw'],['普通行号','ordinal'],['固定区间','range'],['混合编码','mixed']];
    m2!.views.push({id:'packet-'+limit,condition:'引用整理 · '+limit+' Token',kind:'本地可选命令',source:'packet-study',
      heading:'把原始编号写成行号区间，还能还原证据吗？',scope:study.reports+' 份内部合成报告，其中 '+study.eligibleBoth+
        ' 份原有首位支持和反证。一次计入整段 JSON 正文。',base:1,pick:3,axis:1,max:study.eligibleBoth,
      columns:['编码','同时保留','全部保留','空包','证据条数','超限次数'],
      rows:forms.map(([name,key])=>[name,data[key!].both,data[key!].all,data[key!].none,data[key!].items,data[key!].overflows]),
      method:'为同一报告的观测分配稳定行号，按成本选行号或连续区间。验证时重新匹配原始编号、文字、任务与版本。',
      takeaway:'相对普通行号，混合编码双侧可引用的报告数'+difference(data.mixed.both-data.ordinal.both,'份')+
        '。共有 '+data.mixed.all+' 份保留全部证据，固定区间在本组表现相同。',
      caveat:'仅计正文时，全部事实节省 58.2%。附上独立编号字典，节省约 12.4%。隔日引用可能更费 Token。没有测模型回答质量。'});
  }
  for(const key of ['all','tradeoff','correlated','inaccurate','once','single','unavailable']){
    const v=model(3,key,'routing-'+key,'routing-study','先核对权限、版本与来源，再比较预算内一条或两条路径。尽量满足成功率目标，并降低预期读取成本。',2,4,'成功率与成本模拟');
    v.condition='基础试验 · '+v.condition;
    v.axis=2;v.lower=true;delete v.max;
    m3!.views.push(v);
  }
  const conditions={known:'正确标记共同故障',independent:'正确标记独立路径',partial:'部分共同冲击',
    merged:'误合并独立来源',missing:'漏标共同来源',wrong:'分组错位',estimates:'估计次序反转',withdrawn:'重试前撤销一路'};
  for(const [key,label] of Object.entries(conditions)){
    const item=paired.results[key],a=item.metrics.independent,b=item.metrics.both;
    const names={independent:'现有规划',reliable:'高可靠优先',first:'仅改首次',retry:'仅改重试',both:'两阶段分组'};
    m3!.views.push({id:'paired-'+key,condition:'故障分组 · '+label,kind:'试验候选，未启用',source:'paired-routing-study',
      heading:'两条路径可能同时失效，选择如何变化？',scope:label+'。96 组模拟报价，每组 48 次配对请求，共 '+item.n+
        ' 次。理论成功率和期望成本按实际重选的路径计算。',base:0,pick:4,axis:1,max:item.n,
      columns:['选路策略','模拟成功次数','理论成功率','期望成本','实际模拟成本','读取次数'],
      rows:Object.entries(names).map(([id,name])=>{
        const t=item.metrics[id];
        return [name,t.good,percent(t.success,1),t.expected.toFixed(3),t.meanCost.toFixed(3),t.reads];
      }),
      method:'同组路径可能一起失效。先估计至少一路成功的概率下界，首次失败后再按剩余预算和条件概率下界重排备用路径。',
      takeaway:'相对现有规划，模拟成功次数'+difference(b.good-a.good,'次')+'，期望成本'+
        (a.expected===b.expected?'持平':(b.expected>a.expected?'增加 ':'下降 ')+percent(Math.abs(b.expected-a.expected),a.expected))+'。',
      caveat:'分组错误时，成功次数可能减少，成本反而上升。实际商家未提供分组，当前产品保留原有规划。'});
  }
  type RecordRow={profile:number;primary:string;values:Record<string,{d:string}>};
  const scoring:RecordRow[]=JSON.parse((await result('operator-study-first')).toString()).rows;
  for(const key of ['six','combined']){
    const v=model(4,key,key,'operator-study-first','只在有货且口径一致的日期比较同星期的访客、支付转化与销量，核对提价和缺货发生在初跌之前还是之后。',0,key==='six'?1:3,'48 个模拟商品');
    v.details=v.details!.map(r=>[...r,Number(r[1])-Number(r[3])]);
    const strategy=key==='six'?'allTimeline':'adaptive4';
    const errors=scoring.filter(r=>r.values[strategy]!.d!==r.primary);
    const perProduct=[...Map.groupBy(errors,r=>r.profile).values()];
    assert.equal(errors.length,review.decision.n-Number(v.rows[v.pick]![1]));
    const largest=Math.max(...perProduct.map(g=>g.length));
    const deferred=errors.filter(r=>r.values[strategy]!.d==='defer').length;
    v.caveat=errors.length+' 例未答对，涉及 '+perProduct.length+' 个模拟商品，单个商品最多占 '+largest+
      ' 例。其中 '+deferred+' 例为暂缓。'+(key==='six'?'读取量保持一致，无法由此确认真实因果。':'该结果包含两项改动的交互。');
    m4!.views.push(v);
  }
  for(const key of ['4','2','0','1','3']){
    m5!.views.push(model(5,key,'budget-'+key,'operator-study-first',
      '固定首查销量与访客。每次按证据缺口、竞争解释和查询成本重排候选指标，能核验时提前停止。',2,3,'补查预算对照'));
  }
  const masks={all:'全部遮盖条件',recentEdges:'观察期首尾',bothEdges:'两期首尾',baseEdges:'对照期首尾',recentExtremes:'观察期高低日'};
  for(const [key,label] of Object.entries(masks)){
    const s=key==='all'?completion.observed.summary:completion.observed.byMask[key];
    const options={full:'补全所有遮盖日',original:'按日期',shorter:'先查缺日少的一期',weekday:'按星期参考',adaptive:'动态选择日期'};
    const stats=s.paired.original;
    m5!.views.push({id:'days-'+key,condition:'公开交易 · '+label,kind:'公开交易遮盖回放',source:'completion-study',
      heading:'为了确认销量降幅，必须补齐所有日期吗？',scope:'60 个商品，240 对工作周中有 211 对记录完整。仅遮盖已知日，本条件共 '+s.cases+
        ' 组。相同商品的多个条件不能算独立店铺。',base:1,pick:4,axis:1,lower:true,
      columns:['补查顺序','查阅日报次数','平均每组次数'],
      rows:Object.entries(options).map(([id,name])=>[name,s[id],(s[id]/s.cases).toFixed(2)]),
      method:'先算缺失日可能改变结论的销量边界，再选择容易改变判断的日期。只要剩余未知值无法改变阈值结论即可停止。',
      takeaway:'对比按日期补查，动态选择总查阅次数'+difference(s.adaptive-s.original,'次')+'。'+stats.wins+
        ' 组少查，'+stats.ties+' 组相同，'+stats.losses+' 组多查。',
      caveat:'屏蔽和恢复的是真实交易汇总中的已知值。原本未知的 537 个日期未填零。该试验只验证筛查与工作量，不能验证异常原因。'});
  }
  m4!.views.push(...market.m4);
  m5!.views.push(...market.m5);
  return {schema:'operator-defense-v1',digest,sources,modules};
}

export async function renderBoard(){
  const [board,html,css,js]=await Promise.all([boardData(),...['template.html','board.css','board.js']
    .map(name=>readFile(new URL('../docs/defense-board/'+name,import.meta.url),'utf8'))] as const);
  const json=JSON.stringify(board).replaceAll('<','\\u003c');
  return html.replace('@@JSKEY@@',()=>hash('sha256',js,'base64')).replace('@@STYLE@@',()=>css)
    .replace('@@DATA@@',()=>json).replace('@@SCRIPT@@',()=>js);
}
if(import.meta.main){
  const mode=process.argv[2];
  assert.ok(['--build','--check','--pdf'].includes(mode)&&process.argv.length===3);
  const html=await renderBoard();
  if(mode==='--check'){
    const delivered=await readFile(new URL('../offline/defense-board.html',import.meta.url),'utf8');
    assert.ok(delivered===html,'Offline board does not match its verified inputs and template');
  }else{
    await mkdir('dist',{recursive:true});
    await writeFile('dist/defense-board.html',html);
    if(mode==='--pdf'){
      const {chromium}=await import('playwright-core');
      const browser=await chromium.launch();
      try{
        const page=await browser.newPage();
        await page.context().setOffline(true);
        await page.setContent(html);
        await page.emulateMedia({media:'print'});
        await page.waitForSelector('.sheet');
        await page.pdf({path:resolve('dist/defense-board.pdf'),printBackground:true,preferCSSPageSize:true});
      }finally{await browser.close()}
    }
  }
  console.log(mode,hash('sha256',html));
}
