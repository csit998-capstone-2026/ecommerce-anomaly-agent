const names={stockout:'缺货',traffic_decline:'访客流量下降',conversion_decline:'支付转化下降',
  price_or_promotion_change:'价格或促销变化',units_sold:'销量',stock_on_hand:'库存',visitors:'访客',paid_orders:'支付订单',
  price:'价格',promotion_active:'促销'};
const units={units_sold:' 件',stock_on_hand:' 件',visitors:' 人',paid_orders:' 单',price:' 元',promotion_active:''};
const labels={investigate:'建议优先排查',incomparable:'销量暂不可比',uncertain:'暂不归因',joint:'多项指标同时下降',normal:'未达到异常降幅'};
const kind=synthetic=>synthetic===true?'合成数据':synthetic===false?'自报经营数据':'数据性质未声明';
const when=w=>w.start+' 至 '+w.end;
function buttons(title,task,cls='plain'){
  const b=el('button',title,cls);b.type='button';b.addEventListener('click',task);return b;
}
function grid(columns,rows){
  const table=el('table'),head=table.createTHead().insertRow();
  columns.forEach(word=>{const h=el('th',word);h.scope='col';head.append(h)});
  const body=table.createTBody();
  for(const cells of rows){
    const row=body.insertRow();
    cells.forEach((word,i)=>{
      const cell=el(i?'td':'th');
      if(!i)cell.scope='row';
      if(word instanceof Node)cell.append(word);else cell.textContent=word;
      row.append(cell);
    });
  }
  return table;
}
function previewPanel(v,iso){
  const {scope:s,metrics:m,readiness,repairs,conflicts}=v.summary;
  const notices={ready:'可进行诊断',limited:'部分指标不足，归因可能受限',review:'有数据需要核实',incomparable:'本次销量可能无法比较'};
  const box=byId('confirmation');
  write('nature-tag',kind(v.synthetic));
  const summary=el('p',notices[readiness.level],'notice'+(readiness.level==='ready'?'':' warn'));
  const periods=el('p','对照 '+when(s.baselineWindow)+'　观察 '+when(s.anomalyWindow));
  box.replaceChildren(el('h2',s.storeId+' / '+s.skuId),periods,summary);
  if(iso)box.append(el('p','更新 '+iso.updated+'　导出 '+iso.fetched+'（UTC）','muted'));
  const count=w=>w.usableDays+' / '+w.totalDays;
  box.append(el('p','可用天数 / 时段总天数。缺报没有计作 0 件。','muted'),
    grid(['指标','对照','观察','过期记录','冲突天数'],m.map(x=>[names[x.metric],count(x.baseline),count(x.anomaly),x.stale,
      x.baseline.conflictDays+x.anomaly.conflictDays])));
  if(repairs.totalSegments||conflicts.count){
    const pane=el('details');
    pane.append(el('summary','需要核对的记录 · '+repairs.totalSegments+' 个时段'));
    for(const x of repairs.segments){
      const tag={absent:'缺少日期',missing:'缺报',error:'记录异常',stale:'过期',conflict:'来源冲突'}[x.reason];
      pane.append(el('p',names[x.metric]+' · '+(x.window==='baseline'?'对照':'观察')+'　'+
        x.start+(x.start===x.end?'':' 至 '+x.end)+'　'+tag,'muted'));
    }
    if(repairs.truncated)pane.append(el('p','显示前 '+repairs.segments.length+' 个时段，完整数据请核对原件。'));
    box.append(pane);
  }
  box.append(el('p',v.summary.observationCount+' 条逐日指标记录 · 输入版本 '+v.inputVersion.slice(0,12),'muted'));
}
function dateLabel(day){
  const time=el('time');time.dateTime=day;
  time.setAttribute('aria-label',day);
  time.append(el('span',day.slice(0,4)),el('span','-','date-dash'),day.slice(5));
  return time;
}
function rowValue(r){
  if(r.stale)return '已过期';
  if(r.state!=='ok')return stateHint[r.state]??'不可用';
  return r.metric==='promotion_active'?(r.value?'有促销':'无促销'):amount(r.value,8)+units[r.metric];
}
function referencePage(rows,index){
  const start=index*12,end=Math.min(start+12,rows.length);
  const body=rows.slice(start,end).map(x=>{
    const date=el('span');date.append(dateLabel(x.date));
    date.append(el('small','第 '+x.row+' 条'));
    const label=el('span',names[x.metric]);
    label.append(el('small',x.source));
    const value=el('span',rowValue(x));
    if(x.updated){
      const source=el('small','更新 ');source.append(dateLabel(x.updated.slice(0,10)));value.append(source);
    }
    return [date,label,value];
  });
  byId('rows').replaceChildren(grid(['营业日','指标及来源','记录'],body));
  show('pager',rows.length>12);
  write('page',(start+1)+'–'+end+' / '+rows.length);
  byId('prev').disabled=start===0;byId('next').disabled=end===rows.length;
  byId('proof').scrollTop=0;
}
function operations(r){
  const audit=r.phase!=='diagnosed',box=byId('ops-content');
  const cost=r.accounting==='heuristic'?'启发式估算':'读取存档计费，未重新分词';
  const amountText=(r.kept-r.full)+' 项摘要、'+r.full+' 项全文、'+r.omitted+' 项省略。';
  box.replaceChildren(el('p',audit?'这里只核对存档结构和业务结果，没有调用工具或恢复原任务。':
    '本页计算和复核约 '+amount(r.duration)+' 毫秒，未访问外部系统。','notice'),
    el('p','指标读取 '+r.reads.length+' 次　·　局部修复 '+r.repairs+' 次　·　记录 '+r.coverage+' 条'),
    el('p',r.reads.map(k=>names[k]).join(' → '),'muted'),
    el('p','问答证据 '+amount(r.estimatedTokens)+' / '+amount(r.limit)+' Token（'+cost+'）'),
    el('p',amountText,'muted'));
  const titles={schedule:'安排就绪任务',repair:'局部重跑',tool_decision:'核对工具条件',tool_result:'取得指标结果',
    rank:'更新候选排序',verify:'核验判断',context:'分配证据预算',stop:'停止查询'};
  const list=el('ol',null,'trace');
  for(const e of r.stages){
    const decision={execute:'读取',request_approval:'等待确认',block:'阻止'}[e.decision];
    list.append(el('li',titles[e.kind]+(e.metric?' · '+names[e.metric]:'')+(decision?' · '+decision:'')));
  }
  const more=el('details');more.append(el('summary','查看 '+r.stages.length+' 个执行步骤'),list);
  box.append(more,el('p','输入版本 '+r.inputVersion,'muted'));
}
function dailyView(r){
  const box=byId('metric-content');
  const host=el('div');
  box.replaceChildren(...r.quality.map(x=>el('p',x.description)));
  if(r.sensitivity){
    const s=r.sensitivity;
    box.append(el('h3',s.headline),el('p',s.detail+s.margin+s.action),el('p',s.caveat,'muted'));
  }
  box.append(el('h3','逐日记录'),el('p','仅列已读取的日期。* 表示同日还有过期或缺失的来源。','muted'),host);
  const label=el('span'),prev=buttons('上一页',()=>draw(n-1)),next=buttons('下一页',()=>draw(n+1));
  const pager=el('div',null,'row');pager.append(prev,label,next);
  if(r.daily.length>21)box.append(pager);
  let n=0;
  function draw(index){
    n=index;const rows=r.daily.slice(n*21,n*21+21);
    host.replaceChildren(grid(['日期','成交件数','访客','库存'],rows.map(x=>[
      dateLabel(x.date),measured(x.sales,x.salesState),measured(x.people,x.peopleState),measured(x.stock,x.stockState)])));
    label.textContent=(n+1)+' / '+Math.ceil(r.daily.length/21);
    prev.disabled=n===0;next.disabled=(n+1)*21>=r.daily.length;
  }
  draw(0);
}
function titleOf(r){
  if(!r.lead)return labels[r.outcome];
  if(r.later==='stockout'&&r.lead!=='stockout')return '先查'+names[r.lead]+'，再看后续缺货';
  return '优先核对'+names[r.lead];
}
function paintReport(r,readEvidence){
  const archive=r.phase==='archive',s=r.scope;
  const root=byId('report');root.dataset.phase=r.phase;root.dataset.outcome=r.outcome;
  show('download-input',!archive);show('download-report',!archive);show('match',archive);
  const phase=r.phase==='paired'?'两版对照':archive?(r.fromOffline?'离线存档复读':'报告复读'):'离线诊断';
  write('edition',phase+' · '+kind(r.synthetic)+(r.catalog?' · 与公开样本版本相符':'')+(r.revision?' · 补查版':''));
  write('report-title',s.storeId+' / '+s.skuId);
  byId('origin').replaceChildren(el('span','对照 '+when(s.baselineWindow)),el('span','观察 '+when(s.anomalyWindow)),
    el('span','来源未经认证。'+(r.phase==='paired'?'已核对相邻两版原件与补查记录。':archive?'已复算业务判断，输入版本可另用原件核对。':'导出文件含经营信息。')));
  const identity=byId('identity');identity.dataset.run=r.runId;
  identity.textContent=(r.phase!=='diagnosed'?'文件标识 ':'本次标识 ')+r.runId+'　·　输入版本 '+r.inputVersion.slice(0,12);
  const verdict=byId('verdict');
  const title=el('h2');
  const [first,second]=titleOf(r).split('，');
  title.append(el('span',first+(second?'，':'')));
  if(second)title.append(el('span',second));
  verdict.replaceChildren(title,el('p',r.reason),el('p',r.action,'notice'+(r.lead?'':' warn')));
  const m=r.summary,summary=byId('summary');
  const number=(label,value)=>{
    const e=el('div');e.append(el('span',label),el('strong',value));return e;
  };
  summary.replaceChildren(number('对照日均 · 件',amount(m.baselineDailyAverage)),
    number('观察日均 · 件',amount(m.anomalyDailyAverage)),number('销量变化',percent(m.changeRatio)));
  if(m.gap&&m.gap!=='zero_baseline'){
    summary.replaceChildren(el('p','成交记录存在缺口，本次不计算相对变化。','muted'));
  }
  const focus=r.evidence.find(x=>x.drop)?.drop;
  write('focus-day','');
  drawSales(byId('trend'),r.daily.map(x=>[x.date,x.sales]),s.anomalyWindow.start,focus,i=>{
    const x=r.daily[i],word=x.date+'　销量 '+measured(x.sales,x.salesState,' 件')+
      '　访客 '+measured(x.people,x.peopleState,' 人')+'　库存 '+measured(x.stock,x.stockState,' 件');
    write('focus-day',word);return word;
  });
  const facts=byId('facts');facts.replaceChildren();
  const order=x=>x.cause===r.lead?0:x.against?1:2;
  for(const x of r.evidence.toSorted((a,b)=>order(a)-order(b))){
    const d=el('div',null,'fact');
    const badge=el('span',x.against?'反证':'支持','tag'+(x.against?' caution':''));
    const button=buttons('核对 '+x.count+' 条',()=>readEvidence(x.id));
    button.dataset.proof=x.id;
    const subject=el('div');
    subject.append(el('b',names[x.cause]+(x.date?' · '+x.date:'')),el('p',x.text));
    d.append(badge,subject,button);facts.append(d);
  }
  if(!r.evidence.length)facts.append(el('p',r.outcome==='normal'?'未达到降幅条件，不启动原因解释。':
    '当前问答范围没有可引用的原因证据。请核对下方各指标的有效日期。','muted'));
  const rank=byId('rank-content');
  show('ranking',r.evidence.length>0&&r.outcome!=='normal'&&r.outcome!=='incomparable');
  rank.replaceChildren(el('p','列出全部证据的排序分值与条数。0 分可能是没有证据，分值不能换算为概率。','muted'),
    grid(['候选','分值','支持','反证'],r.ranks.map(x=>[names[x.cause],amount(x.score,4),x.pros,x.cons])));
  dailyView(r);operations(r);
}
