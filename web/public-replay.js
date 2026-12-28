function add(parent,tag,text,options={}){
  const el=document.createElement(tag);
  if(text!==null)el.textContent=text;
  Object.assign(el,options);
  parent.append(el);
  return el;
}
const fmt=n=>n.toLocaleString('zh-CN');
function drawCounts(parent,label,n,flips){
  const row=add(parent,'div',null,{className:'public-count'});
  add(row,'span',label+'（'+n+' 个）');
  const bar=add(row,'div',null);
  const fill=add(bar,'i',null);
  fill.style.width=(100*flips/n).toFixed(2)+'%';
  bar.setAttribute('aria-hidden','true');
  add(row,'strong',flips+' 个受单日影响');
}
function present(host,data,start,fetchJson){
  const {summary:s,rows}=data.public;
  const {previousMismatches,currentMismatches,comparisons}=data.thresholds;
  const shell=add(host,'div',null,{className:'public-grid'});
  const metrics=add(shell,'div',null);
  add(metrics,'h3','排除一天后，哪些判断会改变？');
  add(metrics,'p','两期各 28 天。仅统计有成交记录的日期，按 10% 的日均销量降幅筛查。');
  drawCounts(metrics,'达到门槛',s.triggered,s.sensitiveTriggered);
  drawCounts(metrics,'未达门槛',s.cases-s.triggered,s.sensitive-s.sensitiveTriggered);
  add(metrics,'p','共 '+s.cases+' 个商品，其中 '+s.sensitive+' 个会受到单日影响。'+fmt(s.checked)+
    ' 次逐日复核来自同一组商品，无法据此判断异常原因。');
  const subgroup=add(shell,'div',null,{className:'public-selector'});
  const pick=(name,id)=>{
    const label=add(subgroup,'label',name,{htmlFor:id});
    return add(label,'select',null,{id});
  };
  const filter=pick('选择分组','public-filter');
  const sku=pick('选择商品','public-sku');
  const sets=[
    ['fragile','达到门槛且受单日影响',rows.filter(x=>x.triggered&&x.flipCount)],
    ['pass','全部达到门槛',rows.filter(x=>x.triggered)],
    ['near','未达门槛且受单日影响',rows.filter(x=>!x.triggered&&x.flipCount)],
    ['keep','判断保持一致',rows.filter(x=>x.level==='stable')],
    ['all','全部商品',rows],
  ];
  for(const [value,label,items] of sets)add(filter,'option',label+'（'+items.length+'）',{value});
  const outcome=add(subgroup,'p',null,{id:'public-result'});
  outcome.setAttribute('aria-live','polite');
  const actions=add(subgroup,'div',null,{className:'public-actions'});
  const enter=add(actions,'button','诊断此商品',{id:'open-public',type:'button',className:'primary-button'});
  const file=add(actions,'button','下载输入 JSON',{id:'download-public',type:'button',className:'secondary-button'});
  const note=add(subgroup,'p','',{id:'public-message'});
  note.setAttribute('role','status');
  function refresh(){
    const row=rows.find(r=>r.id===sku.value);
    note.textContent='';
    outcome.textContent=(row.triggered?'原始降幅达到门槛。':'原始降幅未达门槛。')+'排除单日后，'+
      row.checked+' 次中有 '+row.flipCount+' 次改变判断。'+(row.first?'优先核对 '+row.first+'。':'');
  }
  function change(){
    const items=sets.find(([key])=>key===filter.value)[2];
    sku.replaceChildren();
    for(const row of items)add(sku,'option','SKU '+row.id,{value:row.id});
    refresh();
  }
  function busy(value){for(const c of [file,enter,filter,sku])c.disabled=value}
  filter.addEventListener('change',change);
  sku.addEventListener('change',refresh);
  change();
  enter.addEventListener('click',async()=>{
    if(enter.disabled)return;
    busy(true);
    try{note.textContent=await start(sku.value)||''}
    catch{note.textContent='无法载入所选商品，请稍后重试。'}
    finally{busy(false)}
  });
  file.addEventListener('click',async()=>{
    if(file.disabled)return;
    const id=sku.value;
    busy(true);
    try{
      const input=await fetchJson('/api/datasets/uci/'+encodeURIComponent(id));
      if(input?.synthetic!==false||input?.diagnosisCase?.skuId!==id)throw Error('Unexpected input');
      const url=URL.createObjectURL(new Blob([JSON.stringify(input,null,2)+'\n'],{type:'application/json'}));
      const link=add(file.parentNode,'a',null,{href:url,download:'uci-'+id+'.json'});
      link.click();
      link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      note.textContent='已准备 '+id+' 的公开交易汇总，含数据来源声明。';
    }catch{note.textContent='下载未成功，未取得匹配的公开汇总。'}
    finally{busy(false)}
  });
  const source=add(host,'p','Chen（2015）· UCI Online Retail · CC BY 4.0 · 正向交易件数按日汇总，缺日未知。');
  const link=add(source,'a','查看数据来源',{href:'https://doi.org/10.24432/C5BW33',target:'_blank',rel:'noreferrer'});
  link.setAttribute('aria-label','在新标签查看 UCI Online Retail 数据来源');
  add(host,'p','数值边界对照 · 另用 '+fmt(comparisons)+' 组构造数值核对 10% 门槛。旧版先求小数日均，'+
    fmt(previousMismatches)+' 次判定与整数基准不符。改为交叉相乘后有 '+fmt(currentMismatches)+' 次不符。'+
    '这些边界值不计入上方商品数。');
}

export async function mountPublicReplay(host,fetchJson,start){
  if(host.dataset.loaded||host.getAttribute('aria-busy')==='true')return;
  host.setAttribute('aria-busy','true');
  host.textContent='正在核对公开交易汇总…';
  try{
    const data=await fetchJson('/api/evaluations/sensitivity',{},10000);
    if(data?.version!=='screen-influence-1'||data.public?.rows?.length!==60)throw Error('Bad data');
    host.replaceChildren();
    present(host,data,start,fetchJson);
    host.dataset.loaded='1';
  }catch{
    host.textContent='公开回放核验未通过。重新展开可重试，其他诊断功能仍可使用。';
  }finally{host.removeAttribute('aria-busy')}
}
