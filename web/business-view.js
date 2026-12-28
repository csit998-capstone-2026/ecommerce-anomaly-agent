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

// An influence check of the timing signal, separate from the two-period 10% screen.
// It only uses the already authorized daily sales series. It cannot change the report.
const dayStamp=date=>{
  if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))return NaN;
  const value=Date.parse(date+'T00:00:00Z');
  return Number.isFinite(value)&&new Date(value).toISOString().slice(0,10)===date?value/86400000:NaN;
};
export function onsetSensitivity(baseline,anomaly,series){
  const start=dayStamp(baseline?.start),end=dayStamp(baseline?.end);
  const recent=dayStamp(anomaly?.start),last=dayStamp(anomaly?.end);
  if(!Array.isArray(series)||!(start+13<=end&&end<recent&&recent<=last)||
      series.length!==end-start+1+last-recent+1)return null;
  const past=[],current=[],seen=new Set();
  const sums=Array(7).fill(0n),counts=Array(7).fill(0);
  let total=0n;
  for(const row of series){
    const day=dayStamp(row?.date),value=row?.units_sold;
    if(!Number.isSafeInteger(value)||value<0||row?.metricStates?.units_sold!=='ok'||seen.has(day))return null;
    seen.add(day);
    const week=((day%7)+7)%7;
    const entry={date:row.date,week,value};
    if(start<=day&&day<=end){
      past.push(entry);sums[week]+=BigInt(value);counts[week]++;total+=BigInt(value);
    }else if(recent<=day&&day<=last)current.push(entry);
    else return null;
  }
  const byDate=(a,b)=>a.date===b.date?0:a.date<b.date?-1:1;
  past.sort(byDate);current.sort(byDate);
  let comparisons=0;
  // Largest whole count strictly below 85 percent of the reference.
  const limit=(sum,n)=>sum===0n?-1:Number((17n*sum-1n)/(20n*BigInt(n)));
  const overall=limit(total,past.length);
  const byWeek=sums.map((sum,w)=>limit(sum,counts[w]));
  const originalLimit=byWeek.map(x=>Math.min(overall,x));
  const first=current.find(row=>{
    comparisons++;
    return row.value<=originalLimit[row.week];
  });
  // Keep a diagnostic for the historical floating-point rule. It no longer determines the result.
  const average=past.reduce((n,r)=>n+r.value,0)/past.length;
  const oldSums=Array(7).fill(0);
  for(const row of past)oldSums[row.week]+=row.value;
  const old=current.find(r=>r.value<.85*Math.min(average,oldSums[r.week]/counts[r.week]));
  const meta={original:first?.date??null,compatible:old?.date===first?.date,checked:past.length,strategy:'ordered'};

  // The largest excluded sale gives the strictest remaining threshold.
  // The all-days and weekday maxima need not come from the same record.
  const groups=Array.from({length:7},()=>[]);
  let max=0,sameMax=0;
  for(const row of past){
    groups[row.week].push(row);
    if(row.value>max)max=row.value;
    if(row.week===current[0].week&&row.value>sameMax)sameMax=row.value;
  }
  if(first===current[0]){
    const floor=Math.min(limit(total-BigInt(max),past.length-1),
      limit(sums[first.week]-BigInt(sameMax),counts[first.week]-1));
    if(first.value<=floor)return {...meta,changes:[],comparisons,decidedByFirst:true};
  }
  const different=new Map();
  for(const [week,group] of groups.entries()){
    // For a fixed weekday, removing a larger count cannot increase any threshold.
    // Every already skipped observation is still above the new threshold.
    let cursor=0;
    for(const row of group.sort((a,b)=>a.value-b.value)){
      const global=limit(total-BigInt(row.value),past.length-1);
      const weekly=limit(sums[week]-BigInt(row.value),counts[week]-1);
      const boundary=w=>Math.min(global,w===week?weekly:byWeek[w]);
      while(cursor<current.length){
        const test=current[cursor];
        comparisons++;
        if(test.value<=boundary(test.week))break;
        cursor++;
      }
      const next=current[cursor];
      if(next===first)continue;
      const tested=!next||first&&first.date<next.date?first:next;
      different.set(row,{excluded:row.date,count:row.value,after:next?.date??null,tested:tested.date,
        sold:tested.value,beforeLimit:originalLimit[tested.week],afterLimit:boundary(tested.week)});
    }
  }
  const changes=past.filter(row=>different.has(row)).map(row=>different.get(row));
  return {...meta,changes,comparisons,decidedByFirst:false};
}

export function renderOnsetReview(panel,dashboard){
  panel.hidden=true;panel.open=false;panel.replaceChildren();
  const run=dashboard?.run;
  if(!run?.sensitivity?.triggered||!['investigate','uncertain','joint'].includes(run.outcome))return;
  const result=onsetSensitivity(run.baselineWindow,run.anomalyWindow,dashboard.series);
  if(!result?.changes.length)return;
  const dated=dashboard.evidence?.filter(e=>e.caseId===run.caseId&&e.salesDropDay)??[];
  if(dated.some(e=>e.salesDropDay!==result.original))return;
  if(run.verification?.timingGap?.day&&run.verification.timingGap.day!==result.original)return;
  const add=(tag,text,parent=panel)=>{
    const node=document.createElement(tag);
    node.textContent=text;parent.append(node);return node;
  };
  const day=value=>value??'没有日期越过单日门槛';
  const bound=n=>n<0?'无可触发的非负件数':n+' 件';
  add('summary','初跌日期复核 · '+result.changes.length+' 个对照日会影响判断');
  add('p','原始单日筛查结果为'+(result.original?' '+result.original:'没有日期越过门槛')+
    '。对照期共 '+result.checked+' 天，每次只排除一天，以下记录会改变最早命中日。');
  const list=add('ul','');
  list.setAttribute('aria-label','影响初跌日期的历史记录');list.tabIndex=0;
  for(const item of result.changes){
    const li=add('li','',list);
    add('strong','假设不计 '+item.excluded+' 的 '+item.count+' 件',li);
    add('span',item.tested+' 实销 '+item.sold+' 件。单日可触发的最大销量由 '+bound(item.beforeLimit)+
      ' 变为 '+bound(item.afterLimit)+'。',li);
    add('span','复算结果为 '+day(item.after)+'。',li);
  }
  add('p','判断初跌日时，销量相对对照期日均和同星期均值的降幅都需超过 15%。这与整段日均销量下降 10% 的筛查不同。请核对上列日期的成交和活动记录，原始报告与数据保持不变。');
  panel.hidden=false;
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
    const gap=check.timingGap;
    const scope=gap.metrics?(gap.metrics.map(m=>names[m]).join('和')||'相关'):
      gap.cause==='stockout'?'库存':'价格或促销';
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
