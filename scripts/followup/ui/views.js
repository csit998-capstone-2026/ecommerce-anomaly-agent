import {description,phases,actionName,bucket,timeName,localDay,filterRows,allowedActions} from './rules.js';

export const $=s=>document.querySelector(s);
export const show=(id,value=true)=>{$(id).hidden=!value};
export const text=(id,value)=>{$(id).textContent=value};
export function el(tag,body,className){
  const node=document.createElement(tag);
  if(className)node.className=className;
  if(body!==undefined)node.textContent=body;
  return node;
}
export function action(label,fn){
  const b=el('button',label,'quiet');
  b.type='button';b.addEventListener('click',fn);return b;
}
function flag(status){return el('span',phases[status],'flag '+status)}
function dateLabel(v){return new Date(v).toLocaleString('zh-CN',{hour12:false,dateStyle:'short',timeStyle:'short'})}
function fromWorkbench(){
  const a=el('a','进入数据与诊断','empty-link');
  a.href='/#workbench';return a;
}
const interval=w=>w.start+' 至 '+w.end;
function change(s){
  if(s.outcome==='incomparable'||!Number.isFinite(s.changeRatio))return '日均销量暂不可比';
  if(!s.changeRatio)return '日均销量持平';
  const percent=Math.abs(s.changeRatio)*100;
  const amount=percent<.05?'不足 0.1%':percent.toFixed(1)+'%';
  return '日均销量'+(s.changeRatio>0?'上升':'下降')+' '+amount;
}

export function cards(rows,openItem,choose,today=localDay()){
  const q={status:$('#phase').value,when:$('#time').value,text:$('#search').value};
  const filtered=filterRows(rows,q,today);
  const counts={open:0,closed:0,today:0,late:0};
  for(const r of rows){
    const k=bucket(r,today);
    if(k==='closed')counts.closed++;
    else counts.open++;
    if(k==='today'||k==='late')counts[k]++;
  }
  for(const button of document.querySelectorAll('[data-group]')){
    const k=button.dataset.group;
    button.querySelector('b').textContent=counts[k];
    button.toggleAttribute('data-has',counts[k]>0);
    button.setAttribute('aria-pressed',String(['open','closed'].includes(k)?q.status===k&&!q.when:q.when===k&&!q.status));
  }
  text('#number',filtered.length+' / '+rows.length);
  $('#items').replaceChildren(...filtered.map(r=>{
    const {source:s}=r;
    const row=el('article',undefined,'case-line');
    const product=el('div',undefined,'product');
    product.append(el('b',s.skuId),el('span',s.storeId,'sub'));
    const result=el('div',undefined,'decision');
    result.append(el('b',description(s)),el('span',r.note,'sub snippet'));
    const k=bucket(r,today);
    const due=el('div',r.due??(k==='closed'?'—':'未安排'),'date '+k);
    if(r.due)due.append(el('span',timeName[k],'sub'));
    const edit=action('查看',()=>openItem(r.id));
    edit.dataset.item=r.id;edit.setAttribute('aria-label','查看 '+s.storeId+' '+s.skuId+' 的跟进');
    row.append(product,result,el('span',r.owner,'owner'),due,flag(r.status),edit);
    return row;
  }));
  show('#order',filtered.length>0);show('#empty',!filtered.length);
  if(!filtered.length){
    const panel=$('#empty');
    if(rows.length)panel.replaceChildren(el('h3','没有符合筛选条件的事项'),el('p','试试清空搜索词或重置筛选条件。'),
      action('重置筛选',()=>$('#clear-filters').click()));
    else panel.replaceChildren(el('h3','还没有跟进事项'),el('p','先运行一次商品诊断，再从报告旁的「登记跟进」安排复查。已有报告也可以直接选择。'),
      fromWorkbench(),action('选择已有报告',choose));
  }
}
export function pickRun(runs,open){
  text('#title','从报告登记');
  text('#edition','本次启动后仍保留的已完成报告');
  const current=runs.filter(r=>r.status==='completed');
  const list=$('#choices');
  list.replaceChildren(...current.map(r=>{
    const b=action(r.storeId+' · '+r.skuId,()=>open(r.runId));
    b.className='';
    b.append(el('small',dateLabel(r.finishedAt)+' · '+(r.parentRunId?'补查后':'原报告')+' · '+r.runId.slice(4,12)));
    return b;
  }));
  if(!current.length)list.append(el('p','尚无已完成的报告。请在此端口进入工作台完成诊断。重启服务后，之前的登记仍在台账中。'));
  list.append(fromWorkbench());show('#choices');
}
const metricName={units_sold:'销量',visitors:'访客',paid_orders:'支付订单',stock_on_hand:'可售库存',price:'售价',promotion_active:'促销状态'};
function previewDays(panel,changes,source){
  const items=changes.find(c=>c.runId===source.runId)?.items;
  if(!items?.length)return;
  const holder=el('div',undefined,'patches');
  const label=({observedDate,metric})=>el('p',observedDate+' · '+metricName[metric],'patch');
  holder.append(el('small','本版补查 '+items.length+' 条'),...items.slice(0,3).map(label));
  if(items.length>3){
    const more=el('details');
    more.append(el('summary','其余 '+(items.length-3)+' 条'),...items.slice(3).map(label));
    holder.append(more);
  }
  panel.append(holder);
}
export function reference(s,prior,via=[],changes=[]){
  const heading=el('div',undefined,'band');
  heading.append(el('h3',s.skuId),el('span',s.synthetic===true?'合成数据':'来源待核实','flag'));
  const panel=$('#reference');
  panel.replaceChildren(heading,el('p',s.storeId),el('p','观察期 '+interval(s.anomalyWindow)),
    el('p','对照期 '+interval(s.baselineWindow)),el('p',change(s),'change'),el('strong',description(s)));
  if(prior){
    const before=el('p','上次判断　'+description(prior));
    before.id='past-decision';panel.append(before);
  }
  if(prior&&via.length){
    const steps=el('ol');steps.id='sequence';
    for(const entry of [...via,s]){
      const step=el('li');
      step.append(el('strong',entry===s?'最新报告':'中间报告'),
        el('p',description(entry)+' · '+change(entry)),el('small','版本 '+entry.inputVersion.slice(0,12)));
      previewDays(step,changes,entry);
      steps.append(step);
    }
    panel.append(steps);
  }else{
    previewDays(panel,changes,s);
    if(!prior&&s.parentVersion&&changes.length)panel.append(el('p','本次从补查结果开始登记，此前的原表不会记为已核实。'));
  }
  panel.append(el('p','版本 '+s.inputVersion.slice(0,12)+' · 仅保存摘要和处理记录，不会改价或补货。','boundary'));
  show('#reference');
}
export function historyView(entries){
  const last=entries.at(-1);
  if(!last){show('#past',false);return}
  text('#edition',phases[last.status]+' · 第 '+last.revision+' 版');
  $('#entries').replaceChildren(...entries.toReversed().map(r=>{
    const li=el('li');
    const line=el('div',undefined,'band');
    line.append(el('strong',r.owner+' · '+actionName[r.action]),flag(r.status));
    li.append(line,el('p',r.note));
    if(['create','attach'].includes(r.action)){
      li.append(el('small',description(r.source)+' · '+change(r.source)+' · 版本 '+r.source.inputVersion.slice(0,12)));
    }
    li.append(el('small',dateLabel(r.at)+' · 第 '+r.revision+' 版'+(r.due?' · 复查日 '+r.due:'')));
    return li;
  }));
  show('#past');
}
export function editForm(item,attach,draft,steps=0){
  $('#record').dataset.steps=String(steps);
  const actions=attach?['attach']:item?allowedActions(item.status):['create'];
  $('#action').replaceChildren(...actions.map(k=>new Option(actionName[k],k)));
  show('#change-label',!!item&&!attach);
  if(draft&&actions.includes(draft.action))$('#action').value=draft.action;
  $('#owner').value=draft?.owner??item?.owner??'';
  $('#note').value=draft?.note??'';
  $('#due').value=draft?.due??item?.due??'';
  $('#fields').disabled=false;
  inputState();
  show('#record');
}
export function inputState(){
  const key=$('#action').value;
  $('#due').disabled=key==='finish';text('#count',Array.from($('#note').value).length+' / 500');
  const batch=key==='attach'?Number($('#record').dataset.steps||0):0;
  text('#save',$('#record').hasAttribute('data-newer')?'核对更新':batch?'依次关联 '+(batch+1)+' 份补查':actionName[key]??'保存');
  text('#note-label',({finish:'核实结果与依据',reopen:'重新打开的原因',attach:'补查变化与下一步'})[key]??'跟进说明');
  text('#rule',batch?'按顺序各留一条记录，说明写在最后一版。':({create:'确认后在本机登记，原始报告请另行下载。',attach:'将保留之前的记录，并追加此次补查。',finish:'办结后停止复查提醒。',reopen:'重新打开后进入核实中。'})[key]??'保存后保留旧版，供后续查看。');
}
export function runtime({session:s,totals:t,limits}){
  $('#runtime').replaceChildren(
    el('p','本机留存　'+t.items+' / '+limits.items+' 项 · 已办结 '+t.closed+' 项 · 共 '+t.events+' 条处理记录'),
    el('p','本次启动　写入 '+s.written+' 次 · 同键重放 '+s.replayed+' 次 · 拦截重复登记 '+s.duplicates+' 次'),
    ...(s.batches?[el('p','连续补查　一并关联 '+s.batches+' 次 · '+s.batchReports+' 份补查')]:[]),
    el('p','并发核对　版本冲突 '+s.stale+' 次 · 其他冲突 '+s.conflicts+' 次 · 暂忙 '+s.busy+' 次 · 存储异常 '+s.errors+' 次'),
    ...(s.reopened||s.uncertain?[el('p','存储连接　重新连接 '+s.reopened+' 次 · 自动重读成功 '+s.retriedReads+' 次 · 提交时中断 '+
      s.uncertain+' 次。中断为累计次数，每次保存以回执为准。')]:[]),
    el('p','自 '+dateLabel(s.since)+' 起，仅统计此服务进程。'));
}
