'use strict';
const el=selector=>document.querySelector(selector);
const content=JSON.parse(el('#embedded').textContent);
const variants=content.sources;
let data=variants?variants.alternate:content;
const layouts={rows:'逐行表',copies:'独立分段',runs:'共享分段',daily:'逐日来源表',cycle:'循环来源表'};
const modes={alternate:'每天轮换',original:'固定不变',weekday:'周末换源',switch:'中途换一次',irregular:'不规则换源'};
if(variants){
  document.title='轮换来源复核 · 电商经营异常诊断系统';
  el('#source-option').hidden=false;
  for(const [key,name] of Object.entries(modes))el('#origin').add(new Option(name,key));
  el('#origin').addEventListener('change',()=>{data=variants[el('#origin').value];draw()});
}
const methods={cycle:'允许循环来源',daily:'允许逐日来源',old:'原版',joint:'整体择优',runs:'共享分段',copies:'独立分段',rows:'共享逐行',
  greedy:'逐步加入',separate:'分开估算',explanation:'只估解释'};
const units={stock_on_hand:['可售库存','件'],units_sold:['销量','件'],visitors:['访客','人'],
  paid_orders:['支付订单','单'],price:['售价','元'],promotion_active:['促销','']};
const statusText={valid:'有效',stale:'过期',missing:'缺报',error:'读取失败',undated:'无更新时间'};
const set=(s,v)=>{el(s).textContent=v};
function add(target,tag,text){
  const node=document.createElement(tag);
  node.textContent=text;
  target.append(node);return node;
}
const money=n=>n.toLocaleString('zh-CN');
const filter=el('#choice'),selector=el('#limit');
set('#kind',variants?'合成来源对照':data.demo?'合成示例 02':data.synthetic?'合成报告':'本地报告');
set('h1',variants?'来源切换后，访客与支付转化还能一起核对吗？':data.demo?'访客下降和缺货，证据够吗？':data.question);
add(el('#dates'),'span','基准期 '+data.baseline.join(' 至 '));
add(el('#dates'),'span','观察期 '+data.observed.join(' 至 '));
el('#to-detail').addEventListener('click',()=>el('#row-title').focus());
el('#to-claims').addEventListener('click',()=>el('#facts button[aria-pressed="true"]').focus());
for(const limit of Object.keys(data.views))selector.add(new Option(money(+limit),limit));
selector.value=data.demo?'1024':selector.options[0].value;
for(const key of Object.keys(methods))if(data.views[selector.value][key])filter.add(new Option(methods[key],key));
if(!data.demo){
  el('#filters').hidden=true;
  set('#meaning','本页展示复核文件内的证据。完整报告可能还有其他证据。');
}
function draw(){
  const limit=+selector.value;
  const card=data.views[limit][filter.value];
  const packet=card.body?JSON.parse(card.body):null;
  const list=packet?.facts||[];
  const left=limit-data.reserved-(card.cost||0);
  el('#data').hidden=el('#raw').hidden=!packet;
  el('#empty').hidden=!!packet;
  const alternative=variants?'cycle':'joint';
  const other=data.views[limit][alternative];
  const next=!packet&&other?.body?JSON.parse(other.body):null;
  set('#reason',packet?'':(card.blocked?'估算时选中的材料实际超限，已拦截。':
    '用当前写法时，额度不足以容纳一条完整证据。')+(next?'':'请调高总上限。'));
  const fit=el('#fit');
  fit.hidden=!next;
  set('#fit',next?'保留当前上限，用「'+methods[alternative]+'」查看 '+new Set(next.facts.map(f=>f.topic)).size+' 项':'');
  fit.onclick=next?()=>{filter.value=alternative;draw();filter.focus()}:null;
  el('#used').hidden=!packet;
  set('#used',packet?(variants?'同一商品、同一组逐日值，仅更换来源。':'')+'本次正文采用'+layouts[packet.layout]+'。':'');
  set('#consumed',packet?'正文 '+money(card.cost)+' Token':'未生成正文');
  set('#breakdown','预留 '+money(data.reserved)+' · 剩余 '+money(left)+' · 上限 '+money(limit));
  set('#unit',data.tokenizer+' 计量 · 仅含完整正文，不含外层文件或消息模板');
  el('#meter i').style.width=((card.cost||0)*100/limit)+'%';
  el('#meter b').style.width=(data.reserved*100/limit)+'%';
  const coverage=el('#coverage');coverage.replaceChildren();
  let eligible=0;
  for(const {key,name,pos,neg} of data.topics){
    eligible+=pos+neg;
    const p=add(coverage,'p','');
    const kept=list.filter(item=>item.topic===key);
    const n=+kept.some(f=>f.side==='supports'),m=+kept.some(f=>f.side==='contradicts');
    if(n<pos||m<neg)p.className='warn';
    add(p,'b',name);
    const has=pos?n?'支持 '+n+' / '+pos:'未放入支持证据':'原无支持证据';
    const missing=neg?m?'反证 '+m+' / '+neg:'未放入反证':'原无反证';
    p.append(has+'　·　'+missing);
  }
  el('#facts').replaceChildren();el('tbody').replaceChildren();
  set('#body',card.body||'');set('#lines','');set('#timing','');
  if(!packet)return;
  set('#retained',list.length+' / '+eligible+' 条');
  if(variants){
    const line=data.views[limit];
    const describe=(key)=>{
      const v=line[key];
      return methods[key]+'　'+(v.body?new Set(JSON.parse(v.body).facts.map(f=>f.topic)).size+' 项，'+v.cost+' Token':'放不下完整证据');
    };
    set('#meaning',['old','daily','cycle'].map(describe).join('。')+'。允许新写法时，仍可以沿用更省的旧写法。');
  }else if(data.demo){
    const same=data.views[limit].rows,compare=data.views[limit].joint;
    const total=value=>value.body?new Set(JSON.parse(value.body).facts.map(f=>f.topic)).size:0;
    set('#meaning','同一上限下，逐行表覆盖 '+total(same)+' 项，整体择优覆盖 '+total(compare)+
      ' 项。每项最多选一条支持证据和一条反证。');
  }
  function inspect(f){
    for(const b of el('#facts').children)b.setAttribute('aria-pressed',String(b.dataset.id===f.id));
    const numbers=new Set(card.link[f.id]);
    const matched=card.points.filter(([n])=>numbers.has(n));
    set('#lines',matched.length+' 行 · '+card.points.length+' 行去重合计');
    const timeline=[f.drop&&'销量开始下降 '+f.drop,f.event&&'证据标记日期 '+f.event].filter(Boolean);
    el('#timing').replaceChildren();
    for(const line of timeline)add(el('#timing'),'span',line);
    if(!timeline.length)set('#timing','原证据未标记变化日期');
    el('tbody').replaceChildren();
    let firstEvent;
    for(const [n,metric,src,date,state,num] of matched){
      const [name,unit]=units[metric];
      const v=num===null?'空':metric==='promotion_active'?(num?'开启':'关闭'):num+' '+unit;
      const tr=add(el('tbody'),'tr','');
      if(date===f.event){tr.className='event';firstEvent??=tr}
      if(date===f.drop)tr.className='start';
      for(const a of [n,date,name,v])add(tr,'td',a);
      if(state!=='valid')add(tr,'td',statusText[state]).className='issue';
      else add(tr,'td',statusText[state]);
      add(tr,'td',src);
    }
    const table=el('#scroll');
    table.scrollLeft=0;table.scrollTop=0;
    if(firstEvent&&table.scrollHeight>table.clientHeight)
      table.scrollTop=Math.max(0,firstEvent.getBoundingClientRect().top-table.getBoundingClientRect().top-table.clientHeight/2);
  }
  for(const f of list){
    const b=add(el('#facts'),'button','');
    b.dataset.id=f.id;b.type='button';b.setAttribute('aria-controls','details');
    const name=data.topics.find(t=>t.key===f.topic).name,against=f.side==='contradicts';
    const topic=add(b,'b',name+' · '+(against?'反证':'支持'));
    if(against)topic.className='against';
    add(b,'span',f.text);
    add(b,'small',f.id+'　行 '+f.rows);
    b.addEventListener('click',()=>inspect(f));
  }
  inspect(list.find(f=>f.side==='contradicts')||list[0]);
}
selector.addEventListener('change',draw);
filter.addEventListener('change',draw);
draw();
