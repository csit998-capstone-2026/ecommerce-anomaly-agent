export function showRoundGaps($,el,csv){
  const tip=$('coverage-tip'),shared=$('shared'),list=$('hole-list'),query=$('hole-search');
  const prev=$('hole-prev'),next=$('hole-next'),info=$('hole-info');
  let rows=[],page=0;
  function draw(){
    const q=query.value.trim().toLowerCase();
    const matches=rows.filter(r=>r.skuId.toLowerCase().includes(q));
    const n=Math.ceil(matches.length/5);
    page=Math.max(0,Math.min(page,n-1));
    prev.disabled=!page;next.disabled=page+1>=n;
    prev.hidden=next.hidden=n<2;
    info.textContent=matches.length?matches.length+' 款需要单独核对'+(n>1?' · 第 '+(page+1)+' / '+n+' 页':''):'没有匹配的商品，请调整搜索词。';
    list.replaceChildren();
    for(const r of matches.slice(page*5,page*5+5)){
      const row=el('li');row.append(el('strong',r.skuId));
      for(const [key,label] of [['absent','缺行'],['blank','成交件数空值'],['bad','成交件数无效'],['duplicate','同日重复']]){
        if(r[key].length)row.append(el('p',label+'　'+r[key].join('、')));
      }
      if(r.undated)row.append(el('p',r.undated+' 行无法辨认日期，请核对原始日期列。'));
      list.append(row);
    }
  }
  query.oninput=()=>{page=0;draw()};
  function flip(step){
    page+=step;draw();info.focus();info.scrollIntoView({block:'center'});
  }
  prev.onclick=()=>flip(-1);next.onclick=()=>flip(1);
  function clear(){
    rows=[];page=0;query.value='';
    for(const part of [tip,shared,list,info])part.replaceChildren();
    $('hole-box').hidden=tip.hidden=shared.hidden=true;
  }
  function show(text,scan){
    clear();
    const message=s=>{tip.hidden=false;tip.textContent=s};
    if(!scan.windows){message('没有有效的统一末日。请先核对日期格式、重复行和数值。');return}
    if(!scan.excluded.gaps&&!scan.excluded.earlier&&!scan.excluded.invalid)return;
    let data;
    try{data=coverageDays(text,scan,csv)}catch{
      message('暂时无法列出缺报日期。请核对原始报表，商品仍按上方口径筛选。');return;
    }
    const common=data.shared.length;
    if(common)message('全店有 '+common+' 天没有记录。展开下方说明，先核对导出范围和店铺日历。');
    else if(!scan.candidates.length)message('没有可选商品。请展开下方说明，核对具体日期和商品。');
    shared.hidden=false;
    if(common)shared.append(el('strong','全店共同缺行 '+common+' 天'),
      el('p',data.shared.join('、')),el('p','这些日期未在报表中找到，不能按零成交计算，也不能据此判断停业。'));
    if(data.items.length){
      shared.append(el('p','以下只列出共同缺行之外的问题。请先核对原始订单和导出记录，再更换报表。'));
      rows=data.items;$('hole-box').hidden=false;draw();
    }
    shared.append(el('p','本次只核对日期和成交件数。其他列、早期记录或合计超出范围仍可能影响筛选。','rk-fine'));
  }
  return {show,clear};
}
