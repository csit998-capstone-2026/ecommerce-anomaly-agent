'use strict';
const doc=/* NOTE_DATA */null;
const get=id=>document.getElementById(id);
const say=(id,text)=>get(id).textContent=text;
const node=(tag,text,cls)=>{
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text)el.textContent=text;
  return el;
};
const title=c=>doc.topics[c];
const period=span=>span.start+' 至 '+span.end;
const budget=get('budget'),query=get('query'),next=get('next');
const observations=new Map(doc.points.map(p=>[p.row,p]));
say('source',doc.example?'合成示例':doc.synthetic===true?'合成数据':'来源待核实');
say('identity',(doc.example?'模拟商品 · 促销到期':doc.store+' ／ '+doc.sku)+'　·　观察期 '+period(doc.after));
say('decision',doc.decision+' 这里比较的是可引用的证据，不判定因果。');
say('reference','基线期 '+period(doc.before)+'　·　观察期 '+period(doc.after)+'\n门店 '+doc.store+'\n商品 '+doc.sku+
  '\n'+(doc.task?'任务 '+doc.task:'内置模拟情境，无线上任务编号')+'\n输入版本 '+doc.version);
doc.cards.forEach((card,i)=>query.add(new Option(card.topics.map(title).join(' 与 '),String(i))));
doc.cards[0].views.forEach(v=>budget.add(new Option(v.budget+' Token',String(v.budget))));
query.value='0';budget.value='32';

function valuesTable(labels,rows){
  const table=node('table');
  const tr=table.createTHead().insertRow();
  for(const text of labels){
    const heading=node('th',text);
    heading.scope='col';tr.append(heading);
  }
  const body=table.createTBody();
  for(const row of rows){
    const line=body.insertRow();
    for(const cell of row)line.insertCell().textContent=String(cell);
  }
  return table;
}
function valueLabel(p){
  if(p.status!=='ok'||p.value===null)return p.status==='error'?'读取失败':'暂无数据';
  const value=p.metric==='促销状态'?(p.value?'开启':'关闭'):String(p.value);
  return value+(p.stale?' · 过期':p.undated?' · 更新时间未知':'');
}
function item(id,view){
  const fact=doc.facts[id];
  const row=node('article');
  const tag=node('div','','tags');
  tag.append(node('span',fact.against?'反证':'支持',fact.against?'against':'support'),
    node('span',view.added.includes(id)?'本题补入':'保留原引用'),node('span',fact.cost+' Token'));
  row.append(tag,node('p',fact.text+'。'));
  if(fact.event&&fact.drop)row.append(node('p','初跌 '+fact.drop+' · 变化 '+fact.event,'small'));
  const details=node('details');
  details.append(node('summary','核对 '+fact.rows.length+' 条观测'));
  details.addEventListener('toggle',()=>{
    if(!details.open||details.children.length>1)return;
    const content=node('div','','raw');
    content.tabIndex=0;content.setAttribute('role','region');content.setAttribute('aria-label','证据 '+id+' 关联观测');
    content.append(node('p',id+' · 序号按报告观测列表从 1 计。','small'));
    const points=fact.rows.map(n=>observations.get(n));
    points.sort((a,b)=>a.day.localeCompare(b.day)||a.row-b.row);
    content.append(valuesTable(['序号','日期','指标','值'],points.map(p=>[p.row,p.day,p.metric,valueLabel(p)])));
    details.append(content);
  });
  row.append(details);
  return row;
}
function renderCard(card,index,v){
  const topic=card.topics[index],gap=card.gaps[index];
  const ids=v.refs.filter(id=>doc.facts[id].cause===topic);
  const box=node('section','','subject'),heading=node('h2',title(topic));
  heading.append(node('span',ids.length+' 条引用'));
  box.append(heading);
  if(!ids.length){
    const reasons={screened:'销量筛查未进入原因比较，先查看原报告。',
      hidden:'报告有相关记录，但原问答没有选入。请核对原报告，调高这里的篇幅也无法补入。',
      missing:'已查数据未形成可用证据。请检查可比日期和数据质量。',
      unread:'本次未查询'+card.unread[index].join('、')+'。请先核对对应报表。',
      ready:'原问答可引用这一项，当前上限未选入。可调高篇幅后再核对。'};
    box.append(node('p',reasons[gap],'empty'));
  }
  for(const id of ids)box.append(item(id,v));
  if(v.opposition.includes(topic))box.append(node('p','此项另有反证尚未列入，请勿单凭当前引用下结论。','attention'));
  return box;
}

function render(){
  const card=doc.cards[Number(query.value)];
  const v=card.views.find(x=>x.budget===Number(budget.value));
  const old=v.comparison[0],now=v.comparison.at(-1);
  say('paper',card.topics.map(title).join(' 与 ')+'　·　'+v.budget+' Token');
  const metric=node('strong',now.directions+' / 2 项可引用');
  get('headline').replaceChildren(metric,node('span','通用选择 '+old.directions+' 项，补入 '+v.added.length+' 条证据'),node('span',
    '正文 '+v.tokens+' / '+v.budget+' Token'));
  const warning=v.opposition.length?v.opposition.map(title).join('、')+'的反证未进入便笺。'+(v.counterExtra?'保留现有引用并补入反证，至少还需 '+v.counterExtra+' 个 Token。':''):'';
  const reason=doc.screened?'未进入原因对照，请查阅原报告。':v.extra===null?
    '原问答缺少可比较的方向。增加篇幅无法补齐。':v.extra>0?
    '如固定本轮原引用，要放下两项还差 '+v.extra+' 个 Token。':'';
  get('notice').classList.toggle('warn',!!warning);
  say('notice',warning+reason||'两项均有引用，请分清支持和反对证据。');
  next.hidden=v.upgrade===null;
  next.textContent=v.upgrade===null?'':'查看 '+v.upgrade+' Token 版';
  get('cards').replaceChildren(...card.topics.map((_,i)=>renderCard(card,i,v)));
  say('prompt',card.text);say('message',v.answer);say('caution',warning+reason||'本题只列原问答范围内的记录。');
  get('table').replaceChildren(valuesTable(['同一上限','方向','反证','漏引','Token'],
    v.comparison.map(x=>[x.label,x.directions+'/2',x.counter,x.lost,x.tokens])));
  say('bound',v.minimum===null?'原问答不能同时提供这两项的依据。':v.extra===0?
    '当前上限足以保留本题的原引用并覆盖两项。':
    (v.minimum?'只考虑覆盖两项，还差 '+v.minimum+' 个 Token。':'允许更换原引用时，可以装下两项。')+
    '保留本题的原引用还差 '+v.extra+' 个 Token。');
  for(const id of ['reply','methods','about'])get(id).open=false;
}
query.addEventListener('change',render);budget.addEventListener('change',render);
next.addEventListener('click',()=>{
  const v=doc.cards[Number(query.value)].views.find(x=>x.budget===Number(budget.value));
  if(v.upgrade!==null){budget.value=String(v.upgrade);render();budget.focus()}
});
get('print').addEventListener('click',()=>window.print());
render();
