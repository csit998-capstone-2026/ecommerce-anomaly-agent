function mountRetry(root,data){
  function node(tag,text,cls,id){
    const el=document.createElement(tag);
    if(text!=null)el.textContent=text;
    if(cls)el.className='rb-'+cls;
    if(id)el.id='retry-'+id;
    return el;
  }
  function region(id){
    const el=node('div',null,null,id);el.setAttribute('role','status');el.setAttribute('aria-atomic','true');return el;
  }
  const para=(text,style)=>node('p',text,style);
  const title=(text)=>node('h3',text);
  const groupBox=(...children)=>{const el=node('div',null,'row');el.append(...children);return el};
  const fmt=n=>n.toLocaleString('en-US');
  const loss=n=>(n*1000).toFixed(3);
  const percent=n=>(n*100).toFixed(2)+'%';
  const sign=n=>n>0?'+'+fmt(n):fmt(n);
  function options(select,labels,key){
    select.replaceChildren();
    for(const [k,label] of Object.entries(labels)){
      const option=node('option',label);option.value=k;select.append(option);
    }
    select.value=key;
  }
  function control(id,name,labels,initial){
    const select=node('select',null,null,id),label=node('label',name);
    label.htmlFor=select.id;label.append(select);
    options(select,labels,initial);
    return {select,label};
  }
  function measures(caption,items){
    const el=node('section',null,'measure');
    el.append(node('h4',caption));
    const dl=node('dl');
    for(const [label,value,key] of items){
      const valueEl=node('dd',value);
      if(key)valueEl.dataset.key=key;
      dl.append(node('dt',label),valueEl);
    }
    el.append(dl);
    return el;
  }
  const remaining=control('remaining','首轮后余额',{0:'0 单位',1:'1 单位',2:'2 单位',3:'3 单位'},'2');
  const price=control('price','C 的新报价',{1:'1 单位',2:'2 单位',3:'3 单位'},'2');
  const group=control('group','C 与 A 的关系',{different:'不同组',same:'同一组',missing:'缺少分组'},'different');
  const slider=node('input',null,null,'slot'),caption=node('label','分配编号'),reset=node('button','恢复示例',null,'reset');
  slider.type='range';slider.min=0;slider.max=63;slider.value=32;
  caption.htmlFor=slider.id;
  reset.type='button';
  const selection=region('choice'),usage=node('div',null,null,'usage');
  const grid=node('div',null,'grid');grid.setAttribute('aria-hidden','true');
  const slotBar=node('div',null,'pick');slotBar.append(caption,reset,slider);
  const section=node('section',null,'scene');
  section.append(title('01　试一笔库存查询'),
    para('主路径 A 首次读取失败，已花 1 单位。A 的成功率估计为 90%。备用 B 与 A 同组，成功率 95%，报价 2。另一条备用 C 的成功率为 80%。'),
    groupBox(remaining.label,price.label,group.label),slotBar,grid,selection,usage);
  const parts=m=>m.parts.map(p=>p.id+' '+p.n+' 格').join('　');
  function assign(){
    const cost=Number(price.select.value),available=Number(remaining.select.value),slot=Number(slider.value);
    const {plan,choice,cost:bill}=retryExample(available,cost,group.select.value,slot);
    const active=plan.reason==='ready',b=plan.models.balanced,ref=plan.models.reference;
    const id=plan.reference;
    const text=choice?'选 '+choice+'　·　再付 '+bill+'，合计 '+(bill+1)+' 单位':'停止　·　没有可负担的备用路径';
    const detail=choice?'普通策略选 '+id+'，这一笔重试限价 '+plan.cap+' 单位。':'不额外发起读取。';
    selection.replaceChildren(node('strong','编号 '+slot+'　'+text),node('span',detail));
    slider.setAttribute('aria-valuetext',slot+'，'+(choice?'选 '+choice:'停止'));
    grid.hidden=!choice;
    grid.replaceChildren();
    if(choice)for(let i=0;i<64;i++){
      const cell=node('span');cell.className=planner.pick(plan,'balanced',i)=== 'B'?'rb-blue':'rb-teal';
      if(i===slot)cell.classList.add('rb-current');
      grid.append(cell);
    }
    if(!active){
      usage.replaceChildren(para(choice?'缺少分组，沿用普通策略。无法估算共同故障时的收益。':
        '余额不足。普通策略也会停止，本次只花首轮的 1 单位。','hint'));
      return;
    }
    const tile=(name,x)=>measures(name,[
      ['独立故障',percent(x.independent/(64e12))],
      ['同组共同故障',percent(x.common/(64e12))],
      ['每千次最坏机会损失',loss(x.regret/(64e12))]]);
    const cause=cost>plan.cap?'C 的报价超过限价。':plan.cap<2?'B 的报价超过限价。':
      group.select.value==='same'?'两条备用都与 A 同组。':'B 单路成功率更高。若同组共用一次冲击，A 失败后 B 也更容易失败。';
    usage.replaceChildren(node('div','限价分配　'+parts(b),'legend'),
      groupBox(tile('普通策略 · 全选 '+id,ref),tile('限价分配 · 64 格',b)),
      para(cause+' 成功率含首轮。上表按 64 格均匀出现计算。一次失败最多再读一条路径。'));
  }
  const info=node('details');
  info.append(node('summary','如何理解分配编号和机会损失？'),
    para('同一输入版本、指标和首条失败路径映射到固定的 0 至 63 号。这里可以逐格查看。重新提交同一份请求不会重新抽签，报价或权限变化仍要重算。'),
    para('仍按最初的请求计，若 A 与 B 独立，两次都失败的概率是 10% × 5%，成功率 99.5%。若共享同一冲击，较可靠的一条决定最终成功率，只有 95%。C 在异组时与 A 配合，两种情况下都是 98%。'),
    para('分别假设已知独立或共同故障，找出该条件下同样限价能取得的最佳成功率。与选定方案相减，取两种差额较大的一个，按每千次表示。这个值越低越好。它描述预期机会损失，模拟中实际成功几次另算。'));
  section.append(info);
  for(const c of [remaining,price,group])c.select.addEventListener('change',assign);
  slider.addEventListener('input',assign);
  reset.addEventListener('click',()=>{
    remaining.select.value='2';price.select.value='2';group.select.value='different';slider.value=32;assign();
  });
  root.append(section);
  assign();

const names={balanced:'限价分配',reference:'普通策略',single:'固定单路',average:'优化两端平均',half:'固定对半',
    conservative:'按共同故障选',previousRetry:'旧策略 · 只换备用',previousBoth:'旧策略 · 两步改选',oracle:'已知真值的期望上界'};
  const states={common:'同组共同故障',independent:'各路独立',quarter:'25% 共同故障',half:'50% 共同故障',
    threeQuarters:'75% 共同故障',wrong:'分组错位',estimates:'概率报价反序',withdraw:'撤回一路',
    price:'一路涨价',missing:'分组丢失'};
  const batch=control('batch','实验批次',{confirmation:'确认批 · 320 组',development:'开发批 · 64 组',legacy:'旧报价 · 96 组'},'confirmation');
  const state=control('state','故障与报价条件',{},'common'),method=control('method','与普通策略比较',names,'balanced');
  const second=node('section',null,'study'),risk=region('loss'),condition=region('condition'),results=node('div',null,null,'results');
  const source=node('div',null,'head');source.append(title('02　两种故障下的理论损失'),batch.label);
  second.append(source,risk);
  const third=node('section',null,'compare');
  third.append(title('03　模拟中实际发生了什么'),groupBox(state.label,method.label),condition,results,
    para('费用是模拟单位，包含首轮。每种条件复用同一批输入，不能把不同条件合成更多独立样本。这里只比较已获准的读取路径。','hint'));
  root.append(second,third);
  const tableKeys=['balanced','single','conservative','average','half','reference'];
  function showLoss(){
    const id=batch.select.value,trial=data[id],c=trial.cases.common;
    const rows=Object.fromEntries(Object.entries(states).filter(([key])=>Object.hasOwn(trial.cases,key)));
    options(state.select,rows,'common');
    method.select.value='balanced';
    const riskRows=tableKeys.map(m=>[names[m],loss(trial.primary[m].actual)]);
    const explanation=(id,k)=>{
      const d=trial.paired[id];
      return '与'+k+'相比，平均减少 '+loss(d.difference)+'，95% 配对区间 ['+d.interval.map(loss).join(', ')+']。'+
        d.better+' 组改善，'+d.tied+' 组持平，'+d.worse+' 组变差。';
    };
    const change=k=>{const x=trial.cases[k].methods;return sign(x.balanced.good-x.reference.good)+' 次'};
    const contrast='限价分配与普通策略相比，每种条件 '+fmt(c.n)+' 次模拟。共同故障 '+change('common')+'，独立故障 '+change('independent')+
      (trial.cases.wrong?'，分组错位 '+change('wrong'):'')+'。';
    const verdict=id==='legacy'?'旧配置只做迁移检查，单路对照的区间包含零。':
      id==='development'?'开发批用于检查实现，采用决定以确认批为准。':
      trial.decision.passed?'确认批达到预设的模拟门槛。正式服务保留原策略，实际效果需用供应商数据再测。':'确认批未达到预设门槛，保留原策略。';
    risk.replaceChildren(para('每组报价先取两个端点中较大的预期损失，再在 '+trial.profiles+' 组间平均。按每千次表示，越低越好。'),
      groupBox(measures('按输入版本实际分配',riskRows),
        measures('限价分配 · 两端条件',[
          ['理想均匀分配',loss(trial.primary.balanced.uniform)],
          ['实际分配',loss(trial.primary.balanced.actual)],
          ['有两路分摊',c.split+' 组'],
          ['无备用路径',c.noBackup+' 组'],
          ['无法开始',c.noFirst+' 组'],
          ['分摊比例平均偏差',percent(c.meanShift)]])),
      para(explanation('reference','普通策略')),para(explanation('single','固定单路')),
      para(contrast,'contrast'),para(verdict+' 区间按报价配置分层重抽 2,000 次，仅描述本次模拟。','hint'));
    compare();
  }
  function compare(){
    const s=state.select.value,m=method.select.value;
    const current=data[batch.select.value].cases[s];
    const ref=current.methods.reference,other=current.methods[m];
    const fields=[['good','成功'],['better','从失败变成功'],['worse','从成功变失败'],
      ['initialFailed','首轮失败'],['withoutRetry','失败后未重试'],['reads','读取次数'],
      ['cost','总费用'],['over','比普通策略多付的请求']];
    function tile(key,method,selected){
      return measures(names[key],fields.map(([id,label])=>[label,fmt(method[id]),selected?id:null])
        .concat([['理论成功率',percent(method.success)],['理论平均费用',method.expected.toFixed(3)]]));
    }
    const warning=m==='oracle'?'该上界使用真实分组和真值概率，普通服务无法知道。它优化成功概率，单次仍可能失败。':
      m.startsWith('previous')?'旧策略遵守总预算，但不受单次限价约束。':
      m==='reference'?'双方都是普通方案。':'与普通策略使用相同首轮和重试机会。';
    const context=s==='wrong'||s==='missing'?'组别关系实际改变 '+current.mislabeled+' / '+current.profiles+' 组。':
      ['estimates','price','withdraw'].includes(s)?'这里按同组共用一次冲击模拟。':'';
    const diff=other.good-ref.good;
    condition.dataset.warn=String(diff<0||other.over>0||other.cost>ref.cost);
    condition.replaceChildren(node('strong',fmt(current.n)+' 次模拟　·　成功 '+sign(diff)+' 次，费用 '+sign(other.cost-ref.cost)+' 单位'),
      node('span',warning+context));
    results.replaceChildren(groupBox(tile('reference',ref,false),tile(m,other,true)));
  }
  batch.select.addEventListener('change',showLoss);
  state.select.addEventListener('change',compare);
  method.select.addEventListener('change',compare);
  showLoss();
}
