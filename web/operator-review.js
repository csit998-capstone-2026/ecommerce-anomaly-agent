// Controls select rows of a verified comparison. No generated display data.
const fixed=(x,places=2)=>Number(x).toFixed(places);
const rate=x=>fixed(x*100)+'%';
const pp=x=>(x>0?'+':'')+fixed(x*100);
const bounds=(values,format)=>values.map(format).join(' 至 ');
const moduleInfo=[
  ['任务调度','Yan Zhuo','空出执行名额后立即安排已就绪的任务，优先处理剩余路径较长的分支。'],
  ['证据预算','Yan Han','在同一 Token 上限中选择摘要或全文，优先同时保留首位原因的支持记录和至少一条反证。'],
  ['工具决策','Zheng Sitian','先执行权限和数据版本检查，再比较最多两次读取的成功机会与成本。重试前重新校验。'],
  ['原因排序','Li Yiheng','在有货日对齐销量、访客和支付订单，核对同星期的变化顺序，识别后发生的调价和同期下跌。'],
  ['定向补查','Li Zhen','先读销量和访客。按可用证据、剩余疑点和查询成本选择下一项指标，每次补查后重新核验。'],
];
const shapes={extended:'五类扩展图',current:'当前四节点图',allParallel:'全部并行条件',serial:'单并发对照',
  chain:'串行依赖',equal:'相近任务时长',parallel:'可并行分支',bottleneck:'关键瓶颈',
  wide:'宽任务图',mispriced:'成本估计不准',retry:'局部重试'};
const networks={all:'全部条件',single:'只有一条路径',tradeoff:'成本与成功率不同',inaccurate:'估计不准',
  correlated:'故障相关',once:'仅够一次读取',unavailable:'部分路径不可用'};
const scenarios={
  steady:'销量平稳',growth:'销量增长',traffic:'访客下降',conversion:'支付转化下降',shortage:'缺货',
  promoEnd:'促销结束',earlyPrice:'提前调价',coincide:'访客与转化同期下降',latePrice:'销量先跌，调价在后',
  trafficStock:'访客先降，随后缺货',trafficConversion:'访客先降，随后转化下降',basket:'每单件数下降',
  missingStock:'缺少库存记录',missingOrders:'缺少支付订单',conflict:'来源冲突',missingTraffic:'缺少访客',
  priceGap:'关键日期价格缺失',zeroBase:'对照期零成交',conversionStock:'转化先降，随后缺货',weeklyLow:'低销量与星期效应',
};

function scheduling(data,key){
  const graph=data.dispatch;
  const row=graph[key]??graph.byShape[key];
  const change=row.criticalSaving;
  const label=change>0?'减少 '+fixed(change)+'%':change===0?'持平':'增加 '+fixed(-change)+'%';
  return {
    heading:'哪种任务图能从调度优化中受益？',
    scope:row.n+' 组配对运行 · 每组采用相同依赖和计时条件 · 单位为毫秒',
    conditions:shapes,filter:'任务结构',
    columns:['方法','平均耗时（ms）','总耗时（ms）'],
    rows:[['批次等待','batch'],['立即补位','refill'],['先进先出','fifo'],['补位 + 关键路径','critical']]
      .map(([title,id])=>[title,fixed(row[id]/row.n),fixed(row[id])]),
    axis:1,lower:true,
    takeaway:'采用相同补位方式时，关键路径排序使累计耗时'+label+'。',
    caveat:key==='current'?'当前四节点只做两项首查，实测没有加速。扩展图的收益不能套用到当前诊断。':
      '执行器运行了真实计时器，延迟是人为设定的。小幅差异会受本机负载影响，不能代表平台接口提速。',
  };
}
function budget(data,key){
  const set=data.evidence.byBudget;
  const row=set.find(r=>String(r.budget)===key);
  const diff=row.report.both-row.balanced.both;
  return {
    heading:'预算变小时，支持与反对记录能否一起留下？',
    scope:row.n+' 份报告中有 '+row.eligibleBoth+' 份同时具备两种证据 · 单条反证可用的有 '+row.eligibleCounter+' 份',
    conditions:Object.fromEntries(set.map(row=>[row.budget,row.budget+' Token'])),filter:'证据预算',
    columns:['方法','同时保留','保留反证','越界次数'],
    rows:[['按优先级','priority'],['按类别平衡','balanced'],['按报告选取','report']]
      .map(([name,id])=>[name,row[id].both,row[id].counter,row[id].overflow]),
    axis:1,max:row.eligibleBoth,
    takeaway:'报告方案同时保留 '+row.report.both+' / '+row.eligibleBoth+' 份，'+
      (diff===0?'与类别平衡方案持平。':'较类别平衡方案'+(diff>0?'多 ':'少 ')+Math.abs(diff)+' 份。'),
    caveat:'使用 cl100k_base 逐条计数。各预算复用相同报告，单项反证覆盖可能下降。没有测量大模型回答质量。',
  };
}
function routing(data,key){
  const group=key==='all'?data.routing.all:data.routing.scenarios[key];
  const methods=group.methods;
  const saving=1-methods.plan.cost/methods.reliable.cost;
  const change=methods.plan.rate-methods.reliable.rate;
  return {
    heading:'选择读取路径时，节约成本要付出什么代价？',
    scope:networks[key]+' · '+group.n+' 个配对请求 · 64 组配置 · 成本为模拟单位',
    conditions:networks,filter:'运行条件',
    columns:['方法','成功率','平均成本','平均调用'],
    rows:[['固定顺序','fixed'],['成本优先','cheap'],['成功率优先','reliable'],['成功率 / 成本','ratio'],['受限路径规划','plan']]
      .map(([name,id])=>[name,rate(methods[id].rate),fixed(methods[id].meanCost,4),fixed(methods[id].meanCalls,3)]),
    axis:1,max:100,
    takeaway:'与成功率优先相比，平均成本'+(saving===0?'持平':(saving>0?'减少 ':'增加 ')+rate(Math.abs(saving)))+
      '，成功率变化 '+pp(change)+' 个百分点。配对 95% 区间为 '+bounds(group.paired.reliable.rate95,pp)+' 个百分点。',
    caveat:'这是同一批读取结果的模拟。98% 为路径规划目标。实际导入仅在本地索引和逐行扫描之间选择。',
  };
}

function contrast(data,a,b){return data.decision.contrasts.find(row=>row.a===a&&row.b===b)?.paired;}
function timing(data,key){
  const {totals,groups,n,breakdown}=data.decision;
  const full=key==='six';
  const a=full?'allOld':'old',b=full?'allTimeline':'adaptive4';
  const details=Object.entries(breakdown).map(([scenario,group])=>[scenarios[scenario],group.n,group[a].correct,group[b].correct]);
  const contrastInfo=contrast(data,a,b).correct;
  const options=full?[['原时间判断',a],['加入时序证据',b]]:
    [['原流程',a],['仅时序改进','timeline'],['仅补查改进','adaptiveOnly'],['两项合用',b]];
  return {
    heading:full?'读取相同六项指标后，时序信息能纠正多少决定？':'把排序和补查拆开，各自贡献了多少？',
    scope:groups+' 个模拟商品 × '+details.length+' 种情形，共 '+n+' 例 · 统计正确归因、正常和暂缓三种决定',
    conditions:{six:'固定读取六项指标',combined:'端到端与消融'},filter:'比较范围',
    columns:['方案','正确决定','错误归因','实际读取'],
    rows:options.map(([label,id])=>[label,totals[id].correct,totals[id].falseStrong,totals[id].reads]),
    axis:1,max:n,
    takeaway:'正确决定增加 '+(totals[b].correct-totals[a].correct)+' 例，比例变化 '+pp(contrastInfo.delta)+
      ' 个百分点。按商品分组的配对 95% 区间为 '+bounds(contrastInfo.interval,pp)+' 个百分点。',
    caveat:'仍有 '+(n-totals[b].correct)+' 例未答对。'+(full?'全部读取只用于隔离时序变化，尚未启用定向补查。':
      '合用的效果包括两项改进及其交互。')+'模拟标签用于检验判断，不能确认真实店铺的因果关系。',
    details,
  };
}

function followUp(data,key){
  const {totals,n}=data.decision;
  const ref=totals['eligible-fixed'+key],adaptive=totals['adaptive'+key];
  const difference=ref.reads-adaptive.reads;
  const cost=adaptive.cost-ref.cost;
  const references=key==='4'?contrast(data,'eligible-fixed4','adaptive4').cost:null;
  return {
    heading:'相同核验规则下，先补查哪一项更合算？',
    scope:n+' 个合成案例 · 锁定两项首查并使用相同停止规则 · 总成本为模拟单位',
    conditions:Object.fromEntries([0,1,2,3,4].map(n=>[n,'最多补查 '+n+' 次'])),filter:'补查上限',
    columns:['顺序','正确决定','错误归因','读取次数','总成本'],
    rows:[['固定顺序','fixed'],['低价优先','cheap'],['同候选固定顺序','eligible-fixed'],['按证据定向补查','adaptive']]
      .map(([name,id])=>{const row=totals[id+key];return [name,row.correct,row.falseStrong,row.reads,row.cost];}),
    axis:3,lower:true,
    takeaway:'相比同候选固定顺序，'+(adaptive.correct===ref.correct?'正确决定数相同':(adaptive.correct>ref.correct?'答对的案例多 ':'答对的案例少 ')+Math.abs(adaptive.correct-ref.correct)+' 例')+
      '，'+(difference===0?'读取次数相同':(difference>0?'少读 ':'多读 ')+Math.abs(difference)+' 次')+
      '，模拟成本'+(cost===0?'持平':(cost>0?'上升 ':'下降 ')+rate(Math.abs(cost)/ref.cost))+'。',
    caveat:references?'按商品配对，每例成本变化的 95% 区间为 '+bounds(references.interval,x=>fixed(x,3))+'。读取更少不代表实际响应同等加快。':
      '次数上限相同，方法可以提前停止。请求变少可能伴随更多暂缓决定，应同时比较正确决定数。',
  };
}
const views=[scheduling,budget,routing,timing,followUp];

export function studyModel(data,number,key){
  return views[number-1](data,key);
}

function el(tag,text,cls){
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  if(cls)node.className=cls;
  return node;
}

export function renderTable({columns,rows,axis,max,lower},caption){
  const wrap=el('div',undefined,'study-table');
  const table=el('table');
  const head=el('thead'),line=el('tr');
  const cap=el('caption',caption,'sr-only');
  columns.forEach((text,index)=>{
    const th=el('th',text+(axis===index?(lower?' ↓':' ↑'):''));
    th.scope='col';
    if(index===axis)th.setAttribute('aria-label',text+(lower?'，越少越好':'，越多越好'));
    line.append(th);
  });
  head.append(line);
  const body=el('tbody');
  const range=axis?(max||Math.max(...rows.map(row=>parseFloat(row[axis])))):0;
  for(const row of rows){
    const tr=el('tr');
    row.forEach((value,index)=>{
      const td=el(index===0?'th':'td');
      if(index===0)td.scope='row';
      else td.dataset.label=columns[index];
      if(index===axis){
        const bar=el('span',undefined,'study-bar');
        const fill=el('i');
        fill.style.width=Math.min(100,range?parseFloat(value)*100/range:0)+'%';
        bar.setAttribute('aria-hidden','true');bar.append(fill);
        td.append(bar,el('span',value));
        td.className='chart-value';
      }else td.textContent=String(value);
      tr.append(td);
    });
    body.append(tr);
  }
  table.append(cap,head,body);
  wrap.tabIndex=0;
  wrap.setAttribute('role','region');
  wrap.setAttribute('aria-label',caption+'，可横向滚动');
  wrap.append(table);
  return wrap;
}

function download(model,number,key,stamp){
  const [name,owner]=moduleInfo[number-1];
  const contents=[
    ['模块','负责人','实验条件',...model.columns,'记录版本'],
    ...model.rows.map(row=>[name,owner,model.conditions[key],...row,stamp]),
  ];
  if(model.details)contents.push([],['场景','数量','原方案正确','新方案正确'],...model.details);
  const csv=contents.map(row=>row.map(val=>'"'+String(val).replaceAll('"','""')+'"').join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));
  const link=el('a');
  link.href=url;link.download='operator-m'+number+'-'+key+'-'+stamp.slice(0,10)+'.csv';
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function present(host,data){
  const choices=['extended','64','all','six','4'];
  const rail=el('div',undefined,'study-modules');
  rail.setAttribute('role','group');rail.setAttribute('aria-label','选择实验模块');
  const article=el('article',undefined,'study-report');
  const header=el('header');
  const heading=el('h2');
  const why=el('p',undefined,'study-method');
  const filter=el('label');
  const label=el('span');
  const select=el('select');
  select.id='study-condition';
  filter.append(label,select);header.append(heading,filter);
  const detail=el('div');
  detail.id='study-detail';detail.setAttribute('aria-live','polite');
  const footer=el('footer');
  const button=el('button','下载当前对照 CSV');
  button.id='study-csv';button.type='button';
  const hint=el('span','本地记录校验通过 · '+data.fingerprint.slice(0,12));
  hint.title=data.fingerprint;
  footer.append(hint,button);
  article.append(header,why,detail,footer);
  let selected=0,model;
  const buttons=moduleInfo.map(([name,owner],index)=>{
    const b=el('button');b.type='button';b.dataset.studyModule=index+1;
    b.setAttribute('aria-controls','study-detail');
    b.append(el('span',String(index+1).padStart(2,'0')),el('b',name),el('small',owner));
    b.addEventListener('click',()=>show(index,true));
    return b;
  });
  function show(index,rebuild){
    selected=index;
    const key=choices[index];
    model=studyModel(data,index+1,key);
    heading.textContent=model.heading;
    if(rebuild){
      buttons.forEach((b,n)=>b.setAttribute('aria-pressed',String(n===index)));
      why.textContent=moduleInfo[index][2];
      label.textContent=model.filter;
      select.replaceChildren(...Object.entries(model.conditions).map(([value,text])=>{
        const option=el('option',text);
        option.value=value;
        return option;
      }));
      select.value=key;
    }
    detail.replaceChildren(el('p',model.scope,'study-scope'),
      renderTable(model,model.heading),
      el('p',model.takeaway,'study-takeaway'),el('p',model.caveat,'study-limit'));
    if(model.details){
      const comparison=el('details');
      comparison.append(el('summary','展开 20 种场景的正确决定数'),
        renderTable({columns:['场景','数量','原方法','改进方法'],rows:model.details},'场景对照'));
      detail.append(comparison);
    }
  }
  select.addEventListener('change',()=>{
    choices[selected]=select.value;
    show(selected,false);
  });
  button.addEventListener('click',()=>download(model,selected+1,choices[selected],data.fingerprint));
  rail.append(...buttons);
  show(0,true);
  host.replaceChildren(rail,article);
}

export async function mountReview(fetchJson){
  const host=document.getElementById('operator-review');
  host.setAttribute('aria-busy','true');
  try{
    const data=await fetchJson('/api/evaluations/operator',{},15000);
    if(data?.schema!=='operator-review-v1'||!data.controlled||!data.synthetic||!/^[a-f0-9]{64}$/.test(data.fingerprint))throw Error();
    present(host,data);
  }catch{
    const warning=el('p','本轮实验记录暂时无法核验。请检查本地服务，或运行 npm run check:operator。','study-warning');
    warning.setAttribute('role','alert');
    const retry=el('button','重新核对','secondary-button');
    retry.type='button';retry.id='study-retry';
    retry.addEventListener('click',()=>{retry.disabled=true;void mountReview(fetchJson);});
    host.replaceChildren(warning,retry);
  }finally{host.removeAttribute('aria-busy');}
}
