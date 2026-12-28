// The proposal edits only the current selection. Preflight and submission
// continue to use the ordinary user-controlled workflow.
export function connectRoundPlan($,el,number,selected,renderList,locate){
  const panel=$('plan'),slots=$('slots'),floor=$('floor'),offer=$('offer');
  const diff=$('diff'),adopt=$('adopt'),undo=$('undo');
  let scan,option,previous;
  const join=ids=>ids.join('、');
  function status(manual=false){
    if(manual)previous=null;
    undo.hidden=!previous;
    if(!option||!panel.open)return;
    const {ids}=option;
    const current=[...selected];
    const add=ids.filter(id=>!selected.has(id));
    const remove=current.filter(id=>!ids.includes(id));
    const same=!add.length&&!remove.length;
    adopt.disabled=same;
    adopt.textContent=same?'当前已选此组合':'采用这 '+ids.length+' 款';
    if(same)diff.textContent='已勾选以上商品。请核对后再预检，改选后需重新比较。';
    else{
      const info=chosenTotals(scan,current);
      diff.textContent=(current.length?'已选 '+current.length+' 款，共少售 '+number(info.selected)+' 件。':'还没有勾选。')+
        (remove.length?'将移出 '+join(remove)+'。':'')+(add.length?'将加入 '+join(add)+'。':'');
    }
  }
  function showTrade(){
    const box=$('trade');box.replaceChildren();
    const diff=compareOmissions(scan.candidates,option.ids);
    if(!diff.out.length){
      box.append(el('p','与同名额按少售优先的商品相同。','rk-fine'));return;
    }
    const signed=n=>n>0?'少售 '+number(n)+' 件':n<0?'多售 '+number(-n)+' 件':'持平';
    const yesterday=new Date(Date.parse(scan.end)-86400000).toISOString().slice(0,10);
    box.append(el('strong','和少售优先相比，多选了 '+join(diff.in)),
      el('p','以下商品未入选。最近两天为 '+yesterday+' 与 '+scan.end+'。','rk-fine'));
    for(const row of diff.out){
      const card=el('div'),text=el('div');
      text.append(el('strong',row.skuId),el('p','前五天'+signed(row.first)+'，最近两天'+signed(row.recent)+'。'));
      if(row.first<=0&&row.recent>0)text.append(el('p','最近两天才转为净少售，建议先看这两天的记录。','rk-warning'));
      const b=el('button','定位');b.type='button';b.setAttribute('aria-label','定位 '+row.skuId+'，清空搜索');
      b.onclick=()=>locate(row.skuId);
      card.append(text,b);box.append(card);
    }
    box.append(el('p','定位会清空搜索，保留勾选。','rk-fine'));
  }
  function compute(){
    if(!scan||panel.hidden||!panel.open)return;
    const k=Number(slots.value),pct=Number(floor.value);
    try{
      option=allocateRound(scan.candidates,k,pct);
    }catch{
      offer.replaceChildren(el('p','暂时无法比较，请核对清单或手动勾选。','rk-warning'));
      option=null;adopt.disabled=true;diff.replaceChildren();$('trade').replaceChildren();return;
    }
    const {ids,covered,required,best,baseResidual,residual,exact,states}=option;
    const intro=el('p','同样查 '+k+' 款，最多覆盖 '+number(best)+' 件。按 '+pct+'% 至少要保留 '+number(required)+' 件。','rk-fine');
    const title=el('strong',join(ids));
    const gap=el('div'),score=el('div');
    gap.append(el('span','覆盖的少售件数'),el('strong',number(covered)+' 件'),
      el('span',best===covered?'已达最大值':'比最大值少 '+number(best-covered)+' 件'));
    score.append(el('span','去掉影响最大的一对日期后'),el('strong',number(residual)+' 件'),
      el('span','按少售优先选则剩 '+number(baseResidual)+' 件'));
    const metrics=el('div','','rk-estimates');metrics.append(gap,score);
    const note=el('p',exact?'精确比较，检查 '+number(states)+' 个组合状态。':
      '比较达到 '+number(states)+' 个状态上限。仅列少售优先组合，未完成优化。',exact?'rk-fine':'rk-warning');
    offer.replaceChildren(intro,title,metrics,note);
    showTrade();status();
  }
  function choose(ids){
    selected.clear();for(const id of ids)selected.add(id);
    renderList();
  }
  adopt.onclick=()=>{
    if(!option||adopt.disabled||!panel.open)return;
    previous=[...selected];choose(option.ids);undo.focus({preventScroll:true});
  };
  undo.onclick=()=>{
    if(!previous||!panel.open)return;
    const ids=previous;previous=null;choose(ids);
    (adopt.disabled?slots:adopt).focus({preventScroll:true});
  };
  panel.ontoggle=slots.onchange=floor.onchange=compute;
  function reset(next){
    panel.open=false;panel.hidden=!next?.candidates.length;
    scan=next;option=previous=null;undo.hidden=true;adopt.disabled=true;
    offer.replaceChildren();diff.replaceChildren();$('trade').replaceChildren();slots.replaceChildren();floor.value='90';
    if(panel.hidden)return;
    const limit=Math.min(5,next.candidates.length);
    for(let k=1;k<=limit;k++)slots.append(new Option(k+' 款',String(k)));
    slots.value=String(Math.min(3,limit));
  }
  return {reset,status};
}
