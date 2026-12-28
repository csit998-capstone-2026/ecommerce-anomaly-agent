import {renderTable} from './operator-review.js';

const groups={recoverable:'单条路径暂时出错',omit:'返回数据缺行',alter:'同编号数值改变',duplicate:'重复记录',error:'工具抛错',
  denied:'无法安全恢复',both:'两条路径均缺行',approval:'备用路径受限',controls:'无损对照',clean:'正常返回',reverse:'记录倒序'};
const names={late:'最后统一核对',restart:'逐批核对，整体重做',single:'逐批核对，仅用索引',local:'逐批核对，局部修复'};
const columns=['方法','结果一致','未发布','暂缓且有差异','其他差异','物理读取','估算工作量'];
const metrics={units_sold:'销量',visitors:'访客',stock_on_hand:'可售库存',price:'价格',
  promotion_active:'促销',paid_orders:'支付订单'};
const format=v=>v.toLocaleString('zh-CN');
const node=(tag,text,id)=>{
  const n=document.createElement(tag);
  if(text)n.textContent=text;
  if(id)n.id=id;
  return n;
};
const examples={recoverable:'omit',denied:'approval',controls:'clean'};
const issues={omit:'缺行',alter:'数值变化',duplicate:'重复',error:'读取失败',
  reverse:'顺序反转',approval:'缺行',both:'缺行'};
const caption='不同读取方式与无干扰参照的对照';
function effect(group){
  if(!group.matchedPairs)return '两条路径都出错或备用读取未获准时，不发布未核对的结果。本组局部修复隔离 '+
    group.local.isolated+' 次。没有可比较的成功配对。';
  const pairs=group.matchedPairs;
  if(!group.savedCalls)return '两种重试方法均有 '+pairs+' 组结果与参照一致，实际读取次数相同。';
  const pct=(group.savedCalls*100/group.restart.calls).toFixed(1);
  return '在双方都恢复的 '+pairs+' 组中，局部修复比整体重做少读 '+format(group.savedCalls)+' 次（'+pct+'%）。'+
    '每次只重读受影响的指标，保留已核对的结果。';
}

function showTraces(trace,example){
  const panel=node('details',null,'repair-traces');
  panel.append(node('summary','查看一次实际读取顺序 · '+groups[example]));
  panel.append(node('p','取固定合成样例 02。每行代表一次工具调用，标出有干扰的步骤。'));
  const compare=node('div',null,'repair-log');
  for(const policy of ['restart','local']){
    const item=trace[policy];
    const part=node('div');
    part.dataset.repairPlan=policy;
    part.append(node('strong',(policy==='restart'?'整体重做':'局部修复')+' · '+item.calls+' 次调用'));
    const entries=node('ol');
    for(const entry of item.ledger){
      const li=node('li');
      const marker=entry.round?'重做 · ':'';
      li.append(node('span',marker+metrics[entry.metric]+' · '+(entry.path==='index'?'索引':'逐行扫描')));
      if(entry.faulted)li.append(node('b',issues[example]));
      entries.append(li);
    }
    part.append(entries,node('p',item.state==='matched'?'与参照一致':item.state==='isolated'?'未发布，已隔离':'结果与参照有差异'));
    compare.append(part);
  }
  panel.append(compare);
  return panel;
}
function save(data,selected,group){
  const lines=[['组别','干扰次数',...columns,'结果文件摘要'],...Object.entries(names).map(([key,name])=>{
    const row=group[key];
    return [groups[selected],group.n,name,row.matched,row.isolated,row.held,row.wrong,row.calls,row.work,data.digest];
  })];
  const csv=lines.map(line=>line.map(cell=>'"'+String(cell).replaceAll('"','""')+'"').join(',')).join('\r\n');
  const href=URL.createObjectURL(new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'}));
  const link=node('a');
  link.href=href;
  link.download='read-repair-'+selected+'.csv';
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(href),1500);
}

function render(container,data){
  const {summary,traces}=data;
  const intro=node('p','11 份合成报表和 1 份公开交易汇总，原始记录固定。对同一份输入改变读取结果，与无干扰时的结论、事实、证据和问答引用逐项比对。');
  const label=node('label','读取条件 ');
  const select=node('select',null,'repair-condition');
  for(const [value,text] of Object.entries(groups)){
    const option=node('option',text);
    option.value=value;
    select.append(option);
  }
  label.append(select);
  const head=node('div',null,'repair-controls');
  const download=node('button','下载当前分组 CSV','repair-csv');
  download.type='button';
  download.className='secondary-button';
  head.append(label,download);
  const compare=node('div',null,'repair-compare');
  const note=node('p',null,'repair-effect');
  note.setAttribute('role','status');
  const current=()=>Object.hasOwn(groups,select.value)?summary[select.value]??summary.byFault[select.value]:null;
  function update(){
    const group=current();
    const key=select.value;
    const rows=Object.keys(names).map(id=>{
      const s=group[id];
      return [names[id],format(s.matched)+' / '+format(group.n),s.isolated,s.held,s.wrong,format(s.calls),format(s.work)];
    });
    const sample=examples[key]||key;
    const n=node('p',group.inputs+' 份输入 · '+group.n+' 组配对实验。同一份报表会重复测试，组数不代表独立商品数。');
    const caveat=node('p','“结果一致”要求报告和证据都相同。引用顺序变化也可能被记为差异。两种路径读取同一份本地数据，'+
      '工作量按访问行数与调用次数估算，未计入逐批核验开销。读取次数变化不能直接推断延迟或业务归因准确率。');
    note.textContent=effect(group);
    compare.replaceChildren(n,renderTable({columns,rows,axis:1,max:group.n},caption),note,
      showTraces(traces[sample],sample),caveat);
  }
  select.addEventListener('change',update);
  download.addEventListener('click',()=>save(data,select.value,current()));
  update();
  container.replaceChildren(intro,head,compare);
}

export async function mountRepair(container,request){
  if(container.dataset.ready||container.getAttribute('aria-busy')==='true')return;
  container.setAttribute('aria-busy','true');
  container.replaceChildren(node('p','正在核对原始调用记录…'));
  try{
    const data=await request('/api/evaluations/read-repair',{},15000);
    if(data?.schema!=='snapshot-repair-1'||!data.controlled||data.summary.all.inputs!==12||
      !/^[0-9a-f]{64}$/.test(data.digest))throw Error('Invalid repair study');
    render(container,data);
    container.dataset.ready='true';
  }catch{
    const retry=node('button','重新核对','repair-retry');
    retry.type='button';retry.className='secondary-button';
    retry.addEventListener('click',()=>mountRepair(container,request));
    container.replaceChildren(node('p','暂时无法核对调用明细。经营诊断不受影响。'),retry);
  }finally{container.removeAttribute('aria-busy')}
}
