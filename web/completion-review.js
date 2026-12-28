import {renderTable} from './operator-review.js';

const sources={observed:'公开交易 · 已知工作日',synthetic:'合成日历 · 48 个轮廓'};
const conditions={all:'全部条件',baseEdges:'对照期首尾',recentEdges:'观察期首尾',bothEdges:'两期首尾',
  recentExtremes:'观察期最高与最低日',full:'完整对照',baseWeekends:'对照期少周末',recentWeekends:'观察期少周末',
  sparse:'共同星期不足',interleaved:'两期交错缺报',lostHigh:'观察期丢失高销量日'};
const methods={full:'核对全部缺报日',original:'先观察期，按日期',shorter:'先查缺报较少的一期',
  weekday:'先观察期，按星期参考值',ideal:'已知所有答案的理论下限',adaptive:'动态选择日期'};
const format=n=>n.toLocaleString('zh-CN');
function add(parent,tag,text,id){
  const el=document.createElement(tag);
  if(text)el.textContent=text;
  if(id)el.id=id;
  parent.append(el);
  return el;
}
function download(lines,name){
  const csv=lines.map(row=>row.map(field=>typeof field==='number'?String(field):'"'+String(field).replaceAll('"','""')+'"').join(',')).join('\r\n');
  const a=document.createElement('a');
  const url=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));
  a.download=name+'.csv';a.href=url;
  document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function valid(data){
  if(data?.schema!=='sales-completion-1'||!data.decisions?.usePriority||!data.decisions.useBoundary||
    data.grid.cases!==31200||data.grid.errors||!/^[a-f0-9]{64}$/.test(data.digest))return false;
  for(const source of Object.keys(sources)){
    const {summary,byMask}=data[source];
    const groups=Object.values(byMask);
    if(!groups.length||Object.keys(byMask).some(key=>!Object.hasOwn(conditions,key)))return false;
    for(const key of ['cases','complete',...Object.keys(methods),'errors']){
      if(groups.reduce((sum,row)=>sum+row[key],0)!==summary[key])return false;
    }
    for(const row of [summary,...groups]){
      if(row.errors||!Number.isSafeInteger(row.cases)||row.cases<1)return false;
      if(Object.keys(methods).some(k=>!Number.isSafeInteger(row[k])||row[k]<row.ideal||row[k]>row.full))return false;
      const pairs=row.paired.original;
      if(pairs.wins+pairs.losses+pairs.ties!==row.cases)return false;
    }
  }
  return true;
}
function render(host,data){
  host.replaceChildren();
  add(host,'p','以日均销量下降 10% 为门槛。参考同星期的销量，优先核对预计更省力的一期。每次只查一天的实际成交件数，直到剩余缺报不再影响判断。');
  const controls=add(host,'div',null,'completion-controls');
  const source=add(add(controls,'label','数据'),'select',null,'completion-source');
  for(const [key,label] of Object.entries(sources))add(source,'option',label).value=key;
  const pick=add(add(controls,'label','隐藏哪些日报'),'select',null,'completion-condition');
  const exportButton=add(controls,'button','下载本组 CSV','completion-csv');
  exportButton.type='button';exportButton.className='secondary-button';
  const box=add(host,'div',null,'completion-detail');
  box.setAttribute('aria-live','polite');
  const columns=['核对顺序','合计核对天数','提前结束次数','判断有误'];
  function refresh(){
    const publicData=source.value==='observed';
    const cohort=data[source.value],all=pick.value==='all';
    const x=all?cohort.summary:cohort.byMask[pick.value];
    const diff=x.original-x.adaptive,benefit=Math.abs(diff);
    const pct=diff&&x.original?'（'+(benefit/x.original*100).toFixed(2)+'%）':'';
    const effect=diff===0?'与原顺序核对天数相同':(diff>0?'少查 ':'多查 ')+format(benefit)+' 天'+pct;
    const subject=sources[source.value]+' · '+conditions[pick.value];
    box.replaceChildren();
    add(box,'p',format(x.cases)+' 个场景。相比按日期核对，动态顺序'+(diff===0?'核对天数相同':effect)+
      '。'+(x.full?'共核对 '+format(x.adaptive)+' 天。':'完整日历不需要追加核对。'),'completion-effect');
    const rows=Object.entries(methods).map(([key,label])=>[label,x[key],x.early[key]??'—',key==='ideal'?'—':x.errors]);
    box.append(renderTable({columns,rows,axis:1,max:x.full,lower:true},subject));
    const pairs=x.paired.original;
    add(box,'p','与原顺序逐例比较，'+format(pairs.wins)+' 个场景少查、'+format(pairs.ties)+
       ' 个持平、'+format(pairs.losses)+' 个多查。理论下限预先知道被遮住的数值，只作参照。');
    if(publicData){
      const {candidates,eligible,excluded,unknown}=data.inventory;
      const sourceNote=add(box,'p','从 '+candidates+' 对工作周中保留 '+eligible+' 对记录齐全的周一至周五，排除 '+excluded+
        ' 对。每对分别遮住 4 组日期。原始窗口中 '+unknown+' 个未知日没有当成零销量。');
      const ref=add(sourceNote,'a','UCI Online Retail · CC BY 4.0');
      ref.href='https://doi.org/10.24432/C5BW33';ref.target='_blank';ref.rel='noopener noreferrer';
    }else{
      add(box,'p','每个合成轮廓有 6 种销量变化和 6 种记录条件，包括完整日历。每期各 28 天。');
    }
    const g=cohort.groupResults.original;
    add(box,'p','全条件按'+(publicData?'商品':'轮廓')+'汇总，'+g.wins+' 个少查、'+g.ties+' 个持平、'+g.losses+
      ' 个多查。同一对象的多种遮盖有相关性。这项实验只衡量核对工作量，无法验证异常原因或实际耗时。');
    exportButton.onclick=()=>download([['来源','条件','场景数',...columns,'少查场景','持平场景','多查场景','校验码'],
      ...rows.map(row=>[sources[source.value],conditions[pick.value],x.cases,...row,
        ...(row[0]===methods.adaptive?[pairs.wins,pairs.ties,pairs.losses]:['','','']),data.digest])],'completion-'+source.value+'-'+pick.value);
  }
  function setup(){
    pick.replaceChildren();
    for(const key of ['all',...Object.keys(data[source.value].byMask)])add(pick,'option',conditions[key]).value=key;
    refresh();
  }
  source.onchange=setup;pick.onchange=refresh;setup();
}
export async function mountCompletion(host,request){
  if(host.dataset.ready||host.getAttribute('aria-busy')==='true')return;
  host.setAttribute('aria-busy','true');
  host.replaceChildren();
  add(host,'p','正在核对补查顺序实验…');
  try{
    const data=await request('/api/evaluations/completion',{},15000);
    if(!valid(data))throw Error('Study mismatch');
    render(host,data);
    host.dataset.ready='true';
  }catch{
    host.replaceChildren();add(host,'p','暂时无法核验补查实验，请收起后重新展开。经营诊断仍可使用。');
  }finally{host.removeAttribute('aria-busy')}
}
