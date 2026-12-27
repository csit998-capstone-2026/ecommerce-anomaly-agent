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
