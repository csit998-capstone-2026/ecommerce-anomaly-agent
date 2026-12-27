// This view is scoped to one immutable report. It never requests additional data.
const states={
  ok:'有效', stale:'已过期', conflict:'同日冲突', missing:'缺失', error:'读取失败', unresolved:'无法唯一定位',
};
function rowState(row,dayState){
  if(row.status==='error')return 'error';
  if(row.status!=='ok'||row.value==null)return 'missing';
  if(row.sourceUpdatedAt!=null&&Date.parse(row.sourceUpdatedAt)<Date.parse(row.observedDate+'T00:00:00Z'))return 'stale';
  return dayState==='conflict'?'conflict':'ok';
}
function periodOf(day,bounds){
  for(const name of ['baseline','anomaly']){
    const w=bounds[name+'Window'];
    if(w&&day>=w.start&&day<=w.end)return name;
  }
  return null;
}

export function evidenceIndex(observations,bounds={},series=[]){
  const byId=new Map();
  const byDay=new Map(series.map(day=>[day.date,day.metricStates]));
  for(const row of observations){
    const id=row.observationId;
    byId.set(id,byId.has(id)?null:row);
  }
  return item=>{
    const dates=new Set(),metrics=new Set();
    const rows=(item.observationIds||[]).map(id=>{
      const row=byId.get(id);
      if(!row||!item.caseId||row.caseId!==item.caseId||(bounds.caseId&&bounds.caseId!==item.caseId)){
        return {id,status:'unresolved'};
      }
      const {observedDate:day,metric}=row;
      dates.add(day);
      metrics.add(metric);
      return {id,row,status:rowState(row,byDay.get(day)?.[metric]),period:periodOf(day,bounds)};
    });
    return {rows,dates:[...dates].sort(),metrics:[...metrics]};
  };
}

export function matchRows(view,{period,date,metric,review}={}){
  return view.rows.filter(entry=>
    (!period||period===entry.period)&&(!date||date===entry.row?.observedDate)&&
    (!metric||metric===entry.row?.metric)&&(!review||entry.status!=='ok'));
}

function append(host,tag,label,className){
  const el=document.createElement(tag);
  if(className)el.className=className;
  if(label!=null)el.textContent=String(label);
  host.append(el);
  return el;
}
function picker(host,label,choices){
  const wrapper=append(host,'label');
  append(wrapper,'span',label);
  const select=append(wrapper,'select');
  select.setAttribute('aria-label',label);
  for(const [value,text] of choices)select.add(new Option(text,value));
  return select;
}

export function mountReader(host,view,names,identity){
  const panel=append(host,'section',null,'raw-reader');
  panel.setAttribute('aria-label',identity+' 关联的观测');
  const controls=append(panel,'div',null,'raw-controls');
  const period=picker(controls,'比较时段',[['','两个时段'],['baseline','对照期'],['anomaly','异常期']]);
  const metric=picker(controls,'经营指标',[['','全部指标'],...view.metrics.map(key=>[key,names[key]||key])]);
  const date=picker(controls,'经营日期',[['','全部日期'],...view.dates.map(day=>[day,day])]);
  const actions=append(panel,'div',null,'raw-actions');
  const label=append(actions,'label');
  const review=append(label,'input');
  review.type='checkbox';
  const flagged=view.rows.filter(x=>x.status!=='ok').length;
  append(label,'span','只看待核对（'+flagged+'）');
  label.hidden=!flagged;
  const reset=append(actions,'button','清除筛选');
  reset.type='button';
  const announcement=append(actions,'span',null,'raw-count');
  announcement.setAttribute('role','status');
  const hint=append(panel,'p','横向滚动查看来源、观测编号和更新时间。','raw-scroll-note');
  const region=append(panel,'div',null,'table-scroll');
  region.tabIndex=0;
  region.setAttribute('role','region');
  region.setAttribute('aria-label',identity+' 的原始观测，可横向滚动');
  const table=append(region,'table',null,'validation-table');
  append(table,'caption','仅筛选本条证据引用的记录，不改变诊断。','sr-only');
  const head=append(append(table,'thead'),'tr');
  for(const column of ['日期','指标','值','单位','来源','观测编号','核对状态','更新时间']){
    append(head,'th',column).scope='col';
  }
  const body=append(table,'tbody');
  function render(){
    const rows=matchRows(view,{period:period.value,metric:metric.value,date:date.value,review:review.checked});
    announcement.textContent=rows.length?'显示 '+rows.length+' / '+view.rows.length+' 条':'没有匹配记录，试试清除筛选。';
    const batch=document.createDocumentFragment();
    for(const {id,row,status} of rows){
      const tr=append(batch,'tr');
      if(!row){
        append(tr,'td','本报告无法唯一定位该条观测，请核对原始文件。').colSpan=8;
        continue;
      }
      const value=row.status==='ok'&&row.value!=null?row.value:states[status];
      const cells=[row.observedDate,names[row.metric]||row.metric,value,row.unit,row.source,id,states[status],row.sourceUpdatedAt??'未提供'];
      for(const text of cells)append(tr,'td',text);
      if(status!=='ok'){
        tr.className='raw-review';
        tr.cells[0].append(' · '+states[status]);
      }
    }
    body.replaceChildren(batch);
    hint.hidden=region.hidden=!rows.length;
    region.scrollTop=0;
    region.scrollLeft=0;
  }
  for(const input of [period,metric,date,review])input.addEventListener('change',render);
  let unavailable;
  function showDay(day=''){
    unavailable?.remove();
    unavailable=undefined;
    period.value=metric.value='';
    review.checked=false;
    if(day&&!view.dates.includes(day)){
      unavailable=new Option('未引用的日期',day);
      date.add(unavailable);
    }
    date.value=day;
    render();
    if(unavailable)announcement.textContent='这条证据未引用该日期。可清除筛选查看原始范围。';
  }
  reset.addEventListener('click',()=>showDay());
  render();
  return showDay;
}

// Each quantity is a count multiplied by a shared scale, including fractional
// weekday expectations. Keep that exact scale until the final display step.
function hundredths(x){
  const n=x<0n?-x:x;
  return (x<0n?'-':'')+(n/100n)+'.'+String(n%100n).padStart(2,'0');
}
function cents(n,d){
  return n<0n?-cents(-n,d):(200n*n+d)/(2n*d);
}
const asDecimal=(n,d)=>hundredths(cents(n,d));

export function splitSales(before,after,scale=1n){
  const valid=row=>Array.isArray(row)&&row.length===3&&row.every(x=>typeof x==='bigint'&&x>0n)&&row[2]>=row[1];
  if(typeof scale!=='bigint'||scale<=0n||!valid(before)||!valid(after))return null;
  const v=[before[0],after[0]],o=[before[1],after[1]],u=[before[2],after[2]];
  const denominator=scale*v[0]*v[1]*o[0]*o[1];
  // V[i] × (O[j]/V[j]) × (U[k]/O[k]). Eight possible states over one denominator.
  const volume=Array.from({length:8},(_,mask)=>{
    const i=mask&1,j=(mask>>1)&1,k=(mask>>2)&1;
    return v[i]*o[j]*u[k]*v[1-j]*o[1-k];
  });
  const paths=[[],[],[]];
  for(const order of [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]]){
    let mask=0;
    for(const key of order){
      const next=mask|(1<<key);
      paths[key].push(volume[next]-volume[mask]);
      mask=next;
    }
  }
  const inbound=cents(u[0],scale),outbound=cents(u[1],scale),diff=outbound-inbound;
  const unit=6n*denominator;
  const amounts=paths.map((values,index)=>{
    const sum=values.reduce((a,b)=>a+b,0n);
    // Floor negative amounts too. Pay the remaining cents in remainder order.
    const rest=((100n*sum)%unit+unit)%unit;
    return {index,sum,rest,amount:(100n*sum-rest)/unit};
  });
  const extra=diff-amounts.reduce((s,x)=>s+x.amount,0n);
  const byRemainder=[...amounts].sort((a,b)=>a.rest===b.rest?a.index-b.index:a.rest>b.rest?-1:1);
  for(let i=0;i<Number(extra);i++)byRemainder[i].amount++;
  const factors=i=>[asDecimal(v[i],scale),asDecimal(o[i]*100n,v[i]),asDecimal(u[i],o[i])];
  const from=factors(0),to=factors(1);
  const parts=amounts.map(({index:i,amount,sum})=>({
    from:from[i],to:to[i],effect:hundredths(amount),
    low:asDecimal(paths[i].reduce((a,b)=>a<b?a:b),denominator),
    high:asDecimal(paths[i].reduce((a,b)=>a>b?a:b),denominator),
    trend:sum<0n?-1:sum>0n?1:0,
  }));
  return {standardized:hundredths(inbound),measured:hundredths(outbound),net:hundredths(diff),parts};
}

const salesKeys=['visitors','paid_orders','units_sold','stock_on_hand'];
const sameLocation=(a,b)=>['caseId','storeId','skuId'].every(k=>typeof a?.[k]==='string'&&a[k]&&a[k]===b?.[k]);

function span(w){
  const day=k=>{
    const date=w?.[k];
    if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))return NaN;
    const t=Date.parse(date+'T00:00:00Z');
    return Number.isFinite(t)&&new Date(t).toISOString().startsWith(date)?t:NaN;
  };
  const start=day('start'),length=(day('end')-start)/86400000+1;
  if(!Number.isInteger(length)||length<1||length>366)return null;
  return Array.from({length},(_,i)=>new Date(start+i*86400000).toISOString().slice(0,10));
}

// Reconcile the dashboard against the already read observations. A partial,
// conflicting or expired day must never be promoted to a complete observation.
function mixRows(series,report,dates){
  if(!Array.isArray(series)||!Array.isArray(report.observations))return null;
  const raw=new Map(),projection=new Map();
  for(const o of report.observations){
    if(!sameLocation(report.diagnosisCase,o)||!dates.has(o.observedDate))return null;
    if(!salesKeys.includes(o.metric))continue;
    const key=o.observedDate+'|'+o.metric;
    const ok=o.status==='ok'&&Number.isSafeInteger(o.value)&&o.value>=0&&
      Date.parse(o.sourceUpdatedAt)>=Date.parse(o.observedDate+'T00:00:00Z');
    raw.set(key,ok&&(!raw.has(key)||raw.get(key)===o.value)?o.value:null);
  }
  for(const row of series){
    const d=row?.date;
    if(!dates.has(d)||projection.has(d))return null;
    const values=salesKeys.map(k=>raw.get(d+'|'+k)??null);
    if(salesKeys.some((k,i)=>(row.metricStates?.[k]==='ok'?row[k]:null)!==values[i]))return null;
    projection.set(d,values);
  }
  for(const d of dates)if(!projection.has(d)&&salesKeys.some(k=>raw.has(d+'|'+k)))return null;
  return projection;
}

function mixWindow(dates,projection){
  const groups=Array.from({length:7},()=>({days:[],counts:[0n,0n,0n]}));
  const window={count:dates.length,used:0,excluded:[]};
  let total=0n,full=true;
  for(const date of dates){
    const [v,o,u,s]=projection.get(date)??[];
    if(u==null)full=false;else total+=BigInt(u);
    const reason=s===0?'stock':[v,o,u,s].some(x=>x==null)?'data':
      (v===0&&o>0)||(o===0&&u>0)||u<o?'counts':null;
    if(reason){window.excluded.push({date,reason});continue}
    const g=groups[new Date(date+'T00:00:00Z').getUTCDay()];
    g.days.push(date);
    g.counts[0]+=BigInt(v);g.counts[1]+=BigInt(o);g.counts[2]+=BigInt(u);
  }
  return {window,groups,total:full?total:null};
}

export function salesMix(task){
  const report=task?.report,run=task?.dashboard?.run,scope=report?.diagnosisCase;
  const keys=report?.queriedMetrics;
  if(task?.status!=='completed'||!report||!run||!task.runId||task.runId!==report.runId||
    !/^[a-f0-9]{64}$/.test(task.inputVersion)||task.inputVersion!==report.inputVersion||
    !sameLocation(task,scope)||!sameLocation(run,scope)||
    !Array.isArray(keys)||!Array.isArray(run.queriedMetrics)||keys.length!==run.queriedMetrics.length||
    keys.some((m,i)=>m!==run.queriedMetrics[i])||salesKeys.some(m=>!keys.includes(m)))return null;
  const first=span(scope.baselineWindow),second=span(scope.anomalyWindow);
  if(!first||!second||first.at(-1)>=second[0]||
    ['baselineWindow','anomalyWindow'].some(k=>scope[k].start!==run[k]?.start||scope[k].end!==run[k]?.end))return null;
  const rows=mixRows(task.dashboard.series,report,new Set([...first,...second]));
  if(!rows)return null;
  const a=mixWindow(first,rows),b=mixWindow(second,rows);
  const weekdays=[];
  let scale=1n;
  for(const day of [1,2,3,4,5,6,0]){
    const base=a.groups[day],recent=b.groups[day];
    if(!base.days.length||!recent.days.length){
      for(const side of [a,b])for(const date of side.groups[day].days)side.window.excluded.push({date,reason:'weekday'});
      continue;
    }
    a.window.used+=base.days.length;b.window.used+=recent.days.length;
    scale*=BigInt(base.days.length);
    weekdays.push({day,baseDays:base.days.length,recentDays:recent.days.length,
      base:base.counts.map(String),recent:recent.counts.map(String)});
  }
  const before=a.window,after=b.window,scopeData={before,after,weekdays};
  for(const w of [before,after])w.excluded.sort((a,b)=>a.date.localeCompare(b.date));
  if([before,after].some(w=>w.used<2||2*w.used<w.count))return {kind:'limited',reason:'coverage',...scopeData};
  const expected=[0n,0n,0n],actual=[0n,0n,0n];
  for(const w of weekdays){
    const weight=scale/BigInt(w.baseDays)*BigInt(w.recentDays);
    for(let i=0;i<3;i++){
      expected[i]+=BigInt(w.base[i])*weight;
      actual[i]+=BigInt(w.recent[i])*scale;
    }
  }
  const breakdown=splitSales(expected,actual,scale);
  if(!breakdown)return {kind:'limited',reason:'empty',...scopeData};
  const direction=x=>x>0n?1:x===0n?0:-1;
  const diverges=a.total===null||b.total===null?null:
    direction(b.total*BigInt(before.count)-a.total*BigInt(after.count))!==direction(actual[2]-expected[2]);
  return {kind:'ready',...scopeData,breakdown,diverges};
}

const mixLabels=['访客','每百访客支付单数','每单件数'];
const mixReasons={stock:'零库存',data:'数据不完整或来源不一致',counts:'访客、支付与销量口径待核对',weekday:'另一段没有同星期可比日'};
const effectText=n=>n==='0.00'||n.startsWith('-')?n:'+'+n;
const netText=n=>n==='0.00'?'差额 0.00 件':(n.startsWith('-')?'少卖 ':'多卖 ')+n.replace('-','')+' 件';
function mixDetails(panel,result){
  const {before,after,weekdays,breakdown}=result;
  const detail=append(panel,'details',null,'mix-detail');
  append(detail,'summary',breakdown?'核对计算顺序、星期和排除日期':'核对星期和排除日期');
  if(breakdown){
    append(detail,'p','销量 = 访客 × 每访客支付单数 × 每单件数。逐项替换有 6 种顺序，取各项变化的平均值。下列范围只反映替换顺序的影响。');
    const ranges=append(detail,'ul',null,'mix-ranges');
    for(const [i,p] of breakdown.parts.entries()){
      const range=p.low===p.high?effectText(p.low):effectText(p.low)+' 至 '+effectText(p.high);
      append(ranges,'li',mixLabels[i]+'　'+range+' 件');
    }
    append(detail,'p','先合计访客、订单和件数，再计算比值。跨日访客按每日人数累加。单日的零成交仍会计入。按精确值计算，将不足 0.01 件的余差按余数分配，保证三项合计等于显示的销量差。');
  }
  if(weekdays.length){
    append(detail,'h4','按星期核对');
    append(detail,'p','每行依次列出访客、支付订单、销量。用对照期同星期的日均数乘观察期可比天数，再合计。');
    const list=append(detail,'ul',null,'mix-week');
    for(const w of weekdays){
      const li=append(list,'li');
      append(li,'strong','周'+'日一二三四五六'[w.day]);
      for(const [label,n,counts] of [['对照',w.baseDays,w.base],['观察',w.recentDays,w.recent]]){
        append(li,'span',label+' '+n+' 天　'+counts[0]+' 人次 · '+counts[1]+' 单 · '+counts[2]+' 件');
      }
    }
  }
  const excluded=before.excluded.concat(after.excluded);
  if(!excluded.length){append(detail,'p','两期所有日期均可比较。');return}
  append(detail,'h4','排除日期 · '+excluded.length+' 天');
  const list=append(detail,'ul',null,'mix-days');
  list.tabIndex=0;
  list.setAttribute('aria-label','按日核对排除原因');
  for(const w of [before,after]){
    for(const e of w.excluded){
      append(list,'li',e.date+'　'+(w===before?'对照期':'观察期')+' · '+mixReasons[e.reason]);
    }
  }
}

export function renderSalesMix(panel,task){
  panel.hidden=true;
  panel.open=false;
  panel.replaceChildren();
  const result=salesMix(task);
  if(!result)return;
  const {before,after,breakdown,diverges,reason}=result;
  const title=append(panel,'summary','可比日销量拆解');
  const note=reason==='coverage'?'可比日不足':'访客或订单合计为零';
  append(title,'span',breakdown?netText(breakdown.net):note);
  const share=w=>w.used+'/'+w.count+' 天';
  const stock=after.excluded.filter(x=>x.reason==='stock').length;
  append(panel,'p','对照期 '+share(before)+' · 观察期 '+share(after)+(stock?' · 已排除观察期零库存 '+stock+' 天':''),'mix-coverage');
  if(!breakdown){
    append(panel,'p',reason==='coverage'?'仅比较同星期、有货且四项数据完整的日期。两期各需至少 2 天，并覆盖各自一半日期。':'一段时间内没有访客或支付订单，无法比较每单件数。请核对访客与支付记录。');
  }else{
    const {parts,standardized,measured}=breakdown;
    append(panel,'h3','同星期有货日　'+standardized+' 件 → '+measured+' 件');
    if(diverges)append(panel,'p','可比日与全期日均销量的变化方向不同。请先核对排除日期和星期分布。','mix-caution');
    const list=append(panel,'ul',null,'mix-parts');
    for(const [i,p] of parts.entries()){
      const item=append(list,'li');
      append(item,'strong',mixLabels[i]);
      const units=[' 人次',' 单',' 件'][i];
      const fine=p.from===p.to&&p.trend?'（变化小于 0.01）':'';
      append(item,'span',p.from+' → '+p.to+units+fine);
      const text=p.effect==='0.00'&&p.trend?(p.trend<0?'减少':'增加')+'不足 0.01':effectText(p.effect);
      append(item,'b',text+' 件',p.trend<0?'mix-down':p.trend?'mix-up':'');
    }
    const multiple=parts.filter(x=>x.trend<0).length>1?'多项指标下降，建议一起核对。':'';
    append(panel,'p',multiple+'这里只分摊可比日的件数差，不能据此判断因果或估算可追回的销量。仅在本页复算，原报告不变。','mix-note');
  }
  mixDetails(panel,result);
  panel.hidden=false;
}
