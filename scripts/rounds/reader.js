// Local-only. No links from report data, storage, or access to service state.
export function createRoundReader(root,files,{outcomeLabels,sample=null}){
  const el=(name,text='',cls='')=>{
    const node=document.createElement(name);
    node.textContent=text;if(cls)node.className=cls;
    return node;
  };
  const id=(node,name)=>{node.id='saved-'+name;return node};
  const action=(name,text,fn)=>{
    const btn=id(el('button',text),name);btn.type='button';btn.onclick=fn;return btn;
  };
  function pickFile(name,title,accept,fn){
    const input=id(el('input'),name);
    input.hidden=true;input.type='file';input.accept=accept;input.setAttribute('aria-label',title);
    input.onchange=()=>{
      const file=input.files?.[0];input.value='';
      if(file)void fn(file);
    };
    return input;
  }
  const status=name=>{
    const node=id(el('p','','sv-status'),name);
    node.setAttribute('role','status');node.setAttribute('aria-atomic','true');return node;
  };
  const issue=(node,copy='',tone='')=>{node.dataset.tone=tone;node.textContent=copy};
  const number=v=>v.toLocaleString('zh-CN');
  const units={units_sold:'销量',visitors:'访客',stock_on_hand:'库存',paid_orders:'支付订单',price:'价格',promotion_active:'促销'};
  const terms=keys=>keys.length?keys.map(k=>units[k]).join('、'):'无';
  const since=s=>new Date(s).toLocaleString('zh-CN',{hour12:false});
  const urls=new Set();
  let opened=0,review=0,current;
  const top=el('div','','sv-start');
  const note=el('div');
  note.append(el('strong','查看已保存的巡检'),el('p','选择本机的巡检 JSON，最大 3 MiB。文件留在此页，关闭后清空。'));
  const buttons=el('div','','sv-actions');
  const input=pickFile('json','选择巡检 JSON','.json,application/json',open);
  const pick=action('pick','选择巡检 JSON',()=>input.click());
  buttons.append(pick,input);
  if(sample)buttons.append(action('sample','试读合成示例',()=>open(new File([sample],'sample.json'))));
  const reset=action('clear','清除查看内容',()=>{clear();pick.focus()});
  reset.hidden=true;buttons.append(reset);
  const msg=status('status'),body=id(el('div'),'body');
  top.append(note,buttons);root.replaceChildren(top,msg,body);
  root.classList.add('sv-view');

  function clear(){
    opened++;review++;current=null;
    for(const url of urls)URL.revokeObjectURL(url);
    urls.clear();body.replaceChildren();issue(msg);input.value='';reset.hidden=true;
  }
  function pairsView(item){
    const details=el('details'),n=item.pairs.changes.length;
    details.dataset.pairs='';
    details.append(el('summary','核对同星期的 7 对日期 · '+(n?n+' 对改变判断':'均达到门槛')));
    details.append(el('p','每次去掉一对日期，重新比较剩余六天。黄底表示不再满足原判断。这项检查不修改报告。','sv-fine'));
    const rows=el('ol','','sv-days');
    for(const pair of item.days){
      const li=el('li');
      const line=el('div');
      line.append(el('span',pair.before+'　'+number(pair.left)+' 件'),el('span',pair.after+'　'+number(pair.right)+' 件'));
      const desc=el('div');
      const diff=pair.delta===0?'两期持平':pair.delta<0?'多售 '+number(-pair.delta)+' 件':'少售 '+number(pair.delta)+' 件';
      const gate=!pair.base?'对照为零，无法比较':pair.changed?'降幅不足 10%':'仍达门槛';
      desc.append(el('span','去掉这对后'+diff),el('strong',gate));
      if(pair.largest)desc.append(el('small','件数影响最大'));
      li.dataset.changed=String(pair.changed);
      li.append(line,desc);rows.append(li);
    }
    details.append(rows);return details;
  }
  function evidenceView(item){
    const details=el('details');
    const {report:r,gaps}=item;
    const remaining=Object.keys(units).filter(k=>!r.queriedMetrics.includes(k));
    details.append(el('summary','证据与来源 · 已查 '+r.queriedMetrics.length+' / 6 项'));
    const detail=el('div','','sv-readings');
    const line=(title,value)=>{const p=el('p');p.append(el('strong',title+'　'),document.createTextNode(value));detail.append(p)};
    line('实际查询',terms(r.queriedMetrics));line('未查询',terms(remaining));
    line('预检有缺报',terms(gaps));line('已查记录中的缺报',item.observedMissing+' 条');
    line('输入核对',item.full?'原报告含全部六项，已按记录复算输入版本。':'仅核对已查记录。可选原 CSV 核对完整输入。');
    if(!r.evidence.length)detail.append(el('p','这份报告没有可引用的原因证据。'));
    const causes={stockout:'缺货',traffic_decline:'访客下降',conversion_decline:'支付转化下降',price_or_promotion_change:'价格或促销变化'};
    const evidence=el('ul');
    for(const e of r.evidence){
      const entry=el('li');
      entry.append(el('strong',(e.polarity==='supports'?'支持':'反对')+' · '+(causes[e.cause]??'候选解释')+'　'),
        document.createTextNode(e.explanation));
      evidence.append(entry);
    }
    detail.append(evidence);
    line('任务号',r.runId);line('输入版本',r.inputVersion);
    details.append(detail);return details;
  }
  function card(item){
    const {report:r,pairs,sku,before,after,delta}=item;
    const part=el('article','','sv-card');
    const heading=el('div','','sv-heading');
    const title=el('h4',sku);title.tabIndex=-1;
    heading.append(title,el('strong','少售 '+number(delta)+' 件'));
    const ratio=(delta/before*100).toFixed(1)+'%';
    part.append(heading,el('p',number(before)+' → '+number(after)+' 件 · 下降 '+ratio,'sv-fine'));
    const badge=el('strong','','sv-check');badge.hidden=true;part.append(badge);
    const diff=el('div','','sv-diff');diff.hidden=true;part.append(diff);
    if(pairs.changes.length){
      const key=pairs.changes[0];
      const why=!key.base?'对照期为零':!key.delta?'两期持平':key.delta<0?'观察期反而更多':'降幅不足 10%';
      part.append(el('p','先核对 '+key.before+' 和 '+key.after+' 的原始订单。去掉这两天后，'+why+'。','sv-caution'));
    }
    const response=el('p','','sv-advice');
    response.append(el('strong',outcomeLabels[r.outcome]+'　'),document.createTextNode(r.recommendation));
    const a=el('a','取回单品报告 JSON');
    const url=URL.createObjectURL(new Blob([JSON.stringify(r)],{type:'application/json'}));
    urls.add(url);a.href=url;a.download='diagnosis-report-'+r.runId+'.json';
    a.setAttribute('aria-label','取回 '+sku+' 的单品报告 JSON');
    part.append(response,pairsView(item),evidenceView(item),a);
    return {part,badge,title,diff};
  }
  function matchPanel(doc,cards){
    const box=el('div','','sv-compare'),inner=el('div','','sv-line');
    const state=status('compare-status');
    const jumps=id(el('div','','sv-actions'),'issues');
    function remove(){
      issue(state);jumps.replaceChildren();
      for(const {badge,diff} of cards){
        badge.hidden=diff.hidden=true;badge.textContent='';diff.replaceChildren();delete badge.dataset.tone;
      }
    }
    function discrepancy(i,check){
      const {title,diff}=cards[i],unavailable=check.status==='unavailable';
      const jump=action('jump-'+i,title.textContent+' · '+(unavailable?'无法核对':'查看差异'),()=>{
        title.focus({preventScroll:true});title.scrollIntoView({behavior:'instant',block:'start'});
      });
      jumps.append(jump);
      diff.hidden=false;
      if(unavailable)diff.append(el('p','请核对门店、商品、14 天日期及日报格式。'));
      else{
        if(check.cells.length){
          diff.append(el('strong','已查记录有 '+check.cells.length+' 处数值变化'));
          const list=el('ul');
          const val=v=>v===null?'缺报':String(v);
          for(const x of check.cells){
            list.append(el('li',x.date+'　'+units[x.metric]+'　存档 '+val(x.old)+' → 原表 '+val(x.now)));
          }
          diff.append(list);
        }else diff.append(el('p','已查数值相同，完整输入未能匹配。无法从这份报告确定未查项的原值。'));
        if(check.gaps.length)diff.append(el('p','缺报情况变化的指标有'+terms(check.gaps)+'。'));
      }
      diff.append(el('p','下方保留当次建议。请先核实原表，再用正确的数据重新诊断。'));
      const back=action('jump-back-'+i,'返回差异清单',()=>{
        jump.focus({preventScroll:true});jump.scrollIntoView({behavior:'instant',block:'center'});
      });
      back.className='sv-back';diff.append(back);
    }
    const input=pickFile('csv','选择用于核对的原始日报','.csv,text/csv',async file=>{
      const token=++review;
      const active=()=>current===doc&&token===review;
      remove();issue(state,'正在本机核对原表…');
      try{
        const results=await files.inspectSheet(doc,file),verdicts=results.map(r=>r.status);
        if(!active())return;
        if(verdicts.length!==cards.length)throw Error();
        for(const [i,{badge}] of cards.entries()){
          const v=verdicts[i];
          issue(badge,{same:'原表相符',different:'与原表不同，请检查版本',unavailable:'原表中无法核对'}[v],v==='same'?'ok':'warning');
          badge.hidden=false;if(v!=='same')discrepancy(i,results[i]);
        }
        const count=kind=>verdicts.filter(v=>v===kind).length;
        const labels=[['same','相符'],['different','不同'],['unavailable','无法核对']];
        issue(state,labels.filter(([k])=>count(k)).map(([k,l])=>count(k)+' 款'+l).join('，')+'。只核对本批日期和商品。',
          count('same')===cards.length?'ok':'warning');
      }catch{
        if(active()){remove();issue(state,'未能读取原表，请选择不超过 1 MiB 的 UTF-8 CSV。','warning')}
      }
    });
    inner.append(el('strong','手上有原始日报？'),input,action('compare','核对原表 CSV',()=>input.click()));
    box.append(inner,el('p','可选。用保存时声明的来源与时间重新核对 14 天输入，含当时未查询的指标。文件仅在本页读取。','sv-fine'),state,jumps);
    return box;
  }
  function display(doc){
    const intro=el('div','','sv-intro');
    const origin=doc.synthetic===true?'合成数据':doc.synthetic===false?'自述真实，未验证':'数据性质未声明';
    const lead=el('div','','sv-line');
    const heading=el('h3',doc.store);heading.tabIndex=-1;
    lead.append(heading,el('strong','只读 · '+origin,'sv-origin'));
    intro.append(lead,el('p','对照 '+doc.baseline+' 至 '+doc.rows[0].days[6].before+'\n观察 '+doc.start+' 至 '+doc.end,'sv-period'));
    const title='保存 '+doc.rows.length+' / '+doc.selected+' 款 · 共少售 '+number(doc.total)+' 件';
    intro.append(el('strong',title,'sv-total'));
    if(doc.selected>doc.rows.length)intro.append(el('p','保存时有 '+(doc.selected-doc.rows.length)+' 款未包含。合计仅计算已保存的商品。','sv-caution'));
    const source=el('details');
    source.append(el('summary','来源与保存范围'),el('p',doc.source),
      el('p','来源更新 '+since(doc.updated)+'，导出 '+since(doc.fetched)+'（本地时间）。'),
      el('p','已检查文件完整性与已查记录。不能认证提交者和业务来源，档案不恢复任务或台账。'),
      el('p','文件校验值 '+doc.checksum,'sv-fine'));
    intro.append(source);
    const cards=doc.rows.map(card);
    body.replaceChildren(intro,matchPanel(doc,cards),...cards.map(x=>x.part));
  }
  async function open(file){
    clear();
    const token=opened;
    reset.hidden=false;issue(msg,'正在检查文件…');
    try{
      const doc=await files.read(file);
      if(token!==opened)return;
      current=doc;display(doc);
      issue(msg,'已在本机读取 '+doc.rows.length+' 份报告。','ok');
    }catch{
      if(token!==opened)return;
      clear();issue(msg,'没有打开任何报告。请选择从巡检保存的 JSON，文件不超过 3 MiB。','warning');
    }
  }
  return {clear,open,focus:()=>pick.focus({preventScroll:true})};
}
