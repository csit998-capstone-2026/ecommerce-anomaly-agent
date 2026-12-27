export const outcomeLabels={
  normal:'未达到异常阈值',
  incomparable:'销量暂不可比',
  joint:'多项指标同期下降',
  investigate:'有优先排查方向',
  uncertain:'暂不归因',
};

export function preflightNote(data,names) {
  const readiness=data?.readiness;
  if(!readiness||readiness.level==='ready')return '';
  const issue=readiness.issues.find(i=>i.metric==='units_sold'&&i.code==='conflict');
  if(issue){
    const day=data.conflicts?.examples?.find(i=>i.metric===issue.metric)?.date;
    return '销量暂不可比。请核对'+(day||'同日')+' 的不同来源记录。';
  }
  if(readiness.level==='incomparable')return '销量暂不可比。请为两期各补齐至少一半日期的有效成交件数。';
  const missing=[...new Set(readiness.issues.filter(i=>i.code==='missing').map(i=>names[i.metric]))].filter(Boolean);
  if(missing.length)return '部分原因无法核实，建议先补齐'+missing.join('、')+'。仍可发起有限诊断。';
  return '数据存在缺口或冲突，请先核对下方标记的指标与日期。';
}

function addWeekdays(panel,warning,w,show){
  const detail=show('section','');
  detail.id='weekday-detail';
  detail.tabIndex=-1;
  const title=show('h3',w.headline,detail);
  title.id='weekday-title';
  detail.setAttribute('aria-labelledby',title.id);
  const explanation=w.explanation.replace(/降幅(未?达到) /,'降幅$1筛查门槛 ');
  show('p',explanation,detail);
  if(w.level!=='stable'&&warning){
    const note=show('div','',warning);
    show('strong',w.headline,note);
    const core=explanation.replace('部分星期仅有一天记录。','');
    show('span',(w.level==='limited'?'':core)+w.action,note);
    const check=show('button','核对可比日期',warning);
    check.type='button';check.className='secondary-button';
    check.setAttribute('aria-controls',detail.id);
    check.addEventListener('click',()=>{
      panel.open=true;
      detail.focus({preventScroll:true});
      detail.scrollIntoView({behavior:'instant',block:'start'});
    });
    warning.hidden=false;
  }
  const grid=show('div','',detail);
  grid.className='weekday-grid';
  const table=show('table','',grid);
  show('caption','每个星期几的有效记录天数与日均销量',table).className='sr-only';
  const head=show('tr','',show('thead','',table));
  for(const text of ['星期','对照期','观察期'])show('th',text,head).scope='col';
  const rows=show('tbody','',table);
  for(const day of w.days){
    const row=show('tr','',rows);
    if(!day.common)row.className='unpaired-day';
    show('th',day.label,row).scope='row';
    for(const [count,avg] of [[day.baselineDays,day.baselineMean],[day.anomalyDays,day.anomalyMean]]){
      const cell=show('td','',row);
      if(avg===null)show('span','无记录',cell);
      else{
        show('span',count+' 天',cell);
        show('b',avg.toLocaleString('zh-CN',{maximumFractionDigits:2})+' 件',cell);
      }
    }
  }
  const readings=show('div','',grid);
  show('h4','各星期记录天数与日均件数',readings);
  const [before,after]=w.excluded;
  show('p','只有两期都有记录的星期参与复核。'+(before||after?'已排除对照期 '+before+' 天、观察期 '+after+' 天。':'')+
    '缺失日期不补零。',readings);
  if(w.alternatives.length){
    show('h4','两期使用相同星期构成后',readings);
    const dl=show('dl','',readings);
    for(const alternative of w.alternatives){
      const item=show('div','',dl);
      item.dataset.mix=alternative.key;
      show('dt',alternative.label,item);
      show('dd',alternative.text+' · '+(alternative.triggered?'达到门槛':'未达门槛'),item);
    }
  }
  show('p','这里仅检查星期构成是否影响门槛判断。漏记的高销量日期仍可能改变结果，需核对原始记录。',readings);
}

export function renderSensitivity(panel,review,weekday,warning){
  if(warning){warning.hidden=true;warning.replaceChildren()}
  panel.hidden=true;
  panel.open=false;
  delete panel.dataset.level;
  panel.replaceChildren();
  if(!review)return;
  panel.dataset.level=review.level;
  const show=(tag,text,parent=panel)=>{
    const element=document.createElement(tag);
    element.textContent=text;
    parent.append(element);
    return element;
  };
  const note=review.level==='sensitive'?' · '+review.flipCount+' 次改变判断':'';
  const single=review.level==='stable'?'单日排除后判断一致':review.level==='limited'?review.headline:'单日排除'+note;
  const label=weekday?.changed?single+' · 按星期对比时判断有变化':review.headline+note;
  show('summary',label);
  show('p',review.detail);
  if(review.examples.length){
    show('p','以下日期对判断影响较大，建议从这些日期开始核对');
    const list=show('ul','');
    for(const item of review.examples){
      const change=item.changeRatio;
      const effect=change===0?'两期日均持平':(change>0?'上升 ':'下降 ')+(Math.abs(change)*100).toFixed(2)+'%';
      const row=show('li','',list);
      show('strong',item.date+' · '+(item.window==='baseline'?'对照期':'观察期'),row);
      show('span','单独排除这一天后，'+effect,row);
    }
  }
  if(review.margin)show('p',review.margin);
  show('p',review.caveat);
  if(weekday)addWeekdays(panel,warning,weekday,show);
  panel.hidden=false;
}

// Display a single day's measured facts separately from a period-level inference.
export function dayFigures(series,day,showOffer){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return '';
  const days=series.filter(row=>row.date===day);
  if(days.length!==1)return '';
  const row=days[0],values=[];
  const columns=[['units_sold','销量','件'],['visitors','访客','人'],['stock_on_hand','库存','件']];
  if(showOffer)columns.push(['price','价格','元'],['promotion_active','促销','']);
  const invalid={conflict:'冲突',error:'读取失败',stale:'已过期',missing:'缺失'};
  for(const [key,name,unit] of columns){
    const status=row.metricStates?.[key];
    if(Object.hasOwn(invalid,status)){values.push(name+' '+invalid[status]);continue;}
    if(!['ok','partial','partial_stale'].includes(status)||!Number.isFinite(row[key]))continue;
    const value=key==='promotion_active'?(row[key]===0?'未促销':'促销中'):name+' '+row[key]+' '+unit;
    values.push(value+(status==='ok'?'':'（部分来源有效）'));
  }
  return values.join(' · ');
}

export function renderCalendarFacts(host,report,makeLink,observations=[]) {
  host.replaceChildren();
  host.hidden=true;
  const {verification:check,outcome}=report.run;
  if(!check||outcome==='normal'||outcome==='incomparable')return;
  const facts=report.evidence;
  const byId=new Map();
  const names={units_sold:'销量',stock_on_hand:'库存',visitors:'访客',price:'价格',paid_orders:'订单',promotion_active:'促销'};
  for(const observation of observations){
    const id=observation.observationId;
    byId.set(id,byId.has(id)||observation.caseId!==report.run.caseId?null:observation);
  }
  const list=document.createElement('ol');
  function add(day,label,body,source){
    if(!day)return;
    const row=document.createElement('li');
    const title=document.createElement('strong'),time=document.createElement('span');
    time.textContent=day;title.textContent=label;
    const text=document.createElement('p');
    text.textContent=body;
    row.append(time,title,text);
    const offer=source?.cause==='price_or_promotion_change'||check.timingGap?.cause==='price_or_promotion_change';
    const figures=dayFigures(report.series||[],day,offer);
    if(figures){
      const note=document.createElement('p');
      note.className='day-figures';
      for(const figure of figures.split(' · ')){
        const value=document.createElement('span');
        value.textContent=figure;
        note.append(value);
      }
      row.append(note);
    }
    if(source){
      const a=document.createElement('a');
      const fields=source.caseId===report.run.caseId?[...new Set((source.observationIds||[])
        .map(id=>byId.get(id)).filter(o=>o?.observedDate===day).map(o=>names[o.metric]).filter(Boolean))]:[];
      a.href=makeLink(source.evidenceId)+(fields.length?'/'+day:'');
      a.textContent=fields.length?'查看当日'+fields.join('、')+'记录':'查看相关证据';
      a.setAttribute('aria-label',a.textContent+'，'+day+' '+label);
      row.append(a);
    }
    list.append(row);
  }
  const timing=check.timing;
  if(check.timingGap){
    const scope=check.timingGap.cause==='stockout'?'库存':'价格或促销';
    add(check.timingGap.day,'起跌日缺少'+scope+'记录','补齐这一天的数据，才能判断变化的先后顺序。',
      facts.find(e=>e.temporalRole==='uncertain'));
  }else if(timing){
    const find=cause=>facts.find(e=>e.cause===cause&&e.timing?.outcome===timing.outcome);
    const change=r=>(100*(1-r)).toFixed(1)+'%';
    const days=timing.start+' 至 '+timing.end;
    if(timing.outcome==='joint'){
      add(days,'访客量同期下降','较对照期对应星期平均低 '+change(timing.trafficRatio)+'。',find('traffic_decline'));
      add(days,'支付转化同期下降','同日支付订单与访客之比较对照期平均低 '+change(timing.conversionRatio)+'。',find('conversion_decline'));
    }else{
      add(days,'有货时成交已经下降','支付转化较对照期对应星期平均低 '+change(timing.conversionRatio)+'。',find('conversion_decline'));
      add(timing.eventDay,'随后出现调价或活动变化','后来的变化无法解释这段初跌。',facts.find(e=>
        e.cause==='price_or_promotion_change'&&e.eventDay===timing.eventDay&&e.polarity==='supports'));
    }
  }else if(check.laterCause==='stockout'){
    const later=facts.find(e=>e.temporalRole==='later_contributor'&&e.cause==='stockout');
    const initial=facts.find(e=>e.cause===check.initialCause&&e.polarity==='supports');
    add(later?.salesDropDay,'销量开始下降',initial?.explanation||'首轮变化已有可比日期。',initial);
    add(later?.eventDay,'随后库存归零','当天销量在前期跌幅之上继续下降。',later);
  }
  if(!list.childElementCount)return;
  const heading=document.createElement('h3');
  heading.textContent='关键日期';
  host.append(heading,list);
  host.hidden=false;
}
