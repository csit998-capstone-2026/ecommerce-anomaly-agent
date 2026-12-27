'use strict';
function showEvidence({views,coverage,pins}){
  const $=id=>document.getElementById(id);
  const set=(id,value)=>{$(id).textContent=value};
  const fmt=n=>n.toLocaleString('en-US');
  const rate=n=>n===null?'无分母':(100*n).toFixed(1)+'%';
  const diff=n=>n===null?'无分母':(n>0?'+':'')+(100*n).toFixed(2);
  const strategies={
    none:'全部不提示',all:'全部提示',total:'两周合计',latest:'仅看次周',both:'两周各自过线',
    median:'同星期差额中位数',weighted:'开发期加权',steady:'删日后仍过线',
    weakest:'同数量 · 按较弱周',pooled:'同数量 · 按合计'
  };
  const statusNames={steady:'删日后仍过线',fragile:'删日改变判断',limited:'删日后无法比较',
    later:'仅次周过线',relapse:'仅首周过线',below:'两周都没过线'};
  const create=(tag,word='',cls='')=>{
    const el=document.createElement(tag);
    if(word!=='')el.textContent=word;
    if(cls)el.className=cls;
    return el;
  };
  function card(id,m){
    const el=create('article');
    el.id='card-'+id;
    el.append(create('h3',strategies[id]));
    const rates=create('div','','rates');
    for(const [key,label] of [['precision','精确率 · 提示后维持'],['recall','召回率 · 维持中被提示']]){
      const item=create('div'),strong=create('strong',rate(m[key]));
      strong.setAttribute('data-'+key,'');
      const [term,explanation]=label.split(' · ');
      const sub=create('span',term);
      sub.append(create('small',explanation));
      item.append(strong,sub);
      rates.append(item);
    }
    el.append(rates,create('p','提示 '+fmt(m.selected)+' 次，维持 '+fmt(m.correct)+' 次。'),
      create('p','未维持 '+fmt(m.falsePositive)+' 次，漏掉 '+fmt(m.missed)+' 次。','quiet'));
    return el;
  }
  function list(id,columns,rows){
    const box=$(id);
    const row=(values,name='',header=false)=>{
      const el=create('div','',header?'thead':'data');
      if(name)el.id=name;
      if(!header)el.dataset.row='';
      values.forEach((field,i)=>{
        const c=create(i===0?'b':'span');
        if(i&&!header)c.append(create('small',columns[i]+' '));
        c.append(String(field));el.append(c);
      });
      return el;
    };
    box.replaceChildren(row(columns,'',true),...rows.map(v=>row(v.items,v.name)));
  }
  function breakdown(id,heading,rows,range){
    list(id,[heading,'组内差','去掉该组'],rows.map(r=>({items:[r.title,diff(r.delta),diff(r.without)]})));
    $(id).append(create('p',range.valid?'逐个去掉'+heading+'后的差值在 '+diff(range.low)+' 至 '+diff(range.high)+' 个百分点之间。':'无法比较。','quiet'));
  }
  function quota(v){
    const ids=['steady','weakest','pooled'];
    const n=v.metrics.steady.selected;
    set('quota','每种方法都提示 '+fmt(n)+' 次。条形显示其中有多少次后来维持。');
    $('matched-counts').replaceChildren(...ids.map(id=>{
      const el=create('div'),bar=create('progress');
      const m=v.metrics[id],label=strategies[id];
      bar.max=n||1;bar.value=m.correct;
      bar.setAttribute('aria-label',label+'，提示后维持 '+fmt(m.correct)+' 次');
      el.append(create('span',label),bar,create('b',fmt(m.correct)+' 次'));
      return el;
    }));
    const line=(id,name)=>{
      const x=v[id],gap=v.metrics.steady.correct-v.metrics[id].correct;
      const count=gap?(gap>0?'多 ':'少 ')+fmt(Math.abs(gap))+' 次':'相同';
      return '与'+name+'排序相比，提示后维持的次数'+count+'，精确率差为 '+diff(x.improvement)+' 个百分点，'+x.usable+' 个有提示的门店时段中有 '+x.positive+' 个更高。';
    };
    set('fair-delta','看删日核验与两种排序的差别。'+line('weakest','按较弱周')+line('pooled','按合计')+
      (v.gate?'预设要求两项都至少高 2 个百分点，且各自在超过一半门店时段中更高。':''));
  }
  function render(){
    const fields=Object.fromEntries([...document.querySelectorAll('input:checked')].map(el=>[el.name,el.value]));
    const v=views.find(row=>Object.keys(fields).every(k=>row[k]===fields[k]));
    const {phase,group,goal,metrics,population:p,base:b,scope:c,matches:x,http:h}=v;
    const grouping=group==='main'?'主组':'稀疏组';
    const outcome=goal==='both'?'每周都过线':'两周合计过线';
    set('scope',v.from+' 至 '+v.through);
    set('count',(phase==='confirmation'?'确认期':'开发期')+' · '+grouping+'共 '+fmt(p.n)+' 次销量下降。其中 '+fmt(p[goal])+' 次在最后两周维持（'+outcome+'）。');
    set('criteria',(group==='main'?'对照期至少售出 14 件，且至少 7 天有成交。':'对照期售出 1 件以上，但不足 14 件或少于 7 天有成交。')+
      '删日核验会依次去掉每个复查日和对照期相同星期的数据，重算该周是否过线。');
    $('summary').replaceChildren(...['both','steady'].map(id=>card(id,metrics[id])));
    const verdict=v.gate?'未达到预设要求，不能据此预测恢复。':'仅作对照，不据此预测恢复。';
    const explanation='删日核验让精确率变化 '+diff(b.improvement)+' 个百分点，保留原有正确提示的 '+rate(b.retention)+'。'+
      v.slots.length+' 个时段中有 '+b.slots+' 个更高，10 家门店中有 '+b.stores+' 家更高。'+
      (v.gate?'预设要求至少提高 5 个百分点，保留一半正确提示，并在至少 5 个时段、8 家店更高。':'');
    $('conclusion').replaceChildren(create('b',verdict),create('span',explanation));
    quota(v);
    list('methods',['复查规则','提示','其中维持','精确率','召回率','F1'],
      Object.entries(metrics).map(([k,m])=>({name:'policy-'+k,items:[strategies[k],fmt(m.selected),fmt(m.correct),rate(m.precision),rate(m.recall),rate(m.f1)]})));
    list('status',['复查结果','总次数','其中维持','维持比例'],
      v.stages.map(s=>({items:[statusNames[s.id],fmt(s.n),fmt(s.hit),rate(s.n?s.hit/s.n:null)]})));
    breakdown('slot-view','时段',v.slots,v.ranges.slot);
    breakdown('store-view','门店',v.shops,v.ranges.shop);
    set('matched','在同店、同时段、同分组中进一步要求对照期、复查首周和次周的件数分别相等。'+
      '可比较的有 '+fmt(x.groups)+' 组，删日稳定 '+fmt(x.steady)+' 次，其他 '+fmt(x.other)+' 次。'+
      '取各组较少一侧的个数作权重，合计 '+fmt(x.weight)+'，加权维持比例差为 '+diff(x.change)+' 个百分点。只适用于这些组。');
    set('scope-counts','本阶段 '+fmt(c.all)+' 个门店商品时段中，对照期零销量 '+fmt(c.zero)+' 个，未达到下降条件 '+fmt(c.ordinary)+
      ' 个。进入复查的主组 '+fmt(c.main)+' 个，稀疏组 '+fmt(c.sparse)+' 个。');
    set('origin','两组合计抽查 '+fmt(h.tasks)+' 个任务，重发 '+fmt(h.replays)+' 次，回执 '+fmt(h.receipts)+' 份，报告下载 '+fmt(h.downloads)+
      ' 份，复查一致 '+fmt(h.confirmed)+' 次。仅用销量得到强归因 '+fmt(h.strong)+' 次。');
    set('uci','另看 UCI 的 '+coverage.all+' 个商品，'+coverage.drops+' 个触发销量下降，原诊断期均有缺失日期，能使用的有 '+coverage.usable+' 个。缺失日期没有补成零。');
    set('digest','SHA-256  '+pins[phase]);
  }
  document.querySelectorAll('input').forEach(el=>el.addEventListener('change',render));
  render();
}
