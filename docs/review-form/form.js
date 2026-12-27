'use strict';
(()=>{
const el=id=>document.getElementById(id);
const form=JSON.parse(el('payload').textContent);
const add=(parent,tag,text)=>{
  const child=document.createElement(tag);
  if(text!==undefined)child.textContent=text;
  parent.append(child);
  return child;
};
let current=0;
let answers=form.cases.map(c=>({id:c.id,choice:'',keys:[],causes:[],next:[]}));
const answer=()=>answers[current],item=()=>form.cases[current];
const stateNames={ok:'有效',missing:'缺值',stale:'过期',error:'错误'};
function note(text,error=false){
  el('note').textContent=text;
  el('note').dataset.error=String(error);
}
function message(i){
  try{validateRow(form.cases[i],answers[i],true);return ''}
  catch(e){return e.message}
}
function update(){
  const active=answer();
  const hints=answers.map((_,i)=>message(i));
  const done=hints.filter(h=>!h).length;
  el('hint').textContent=hints[current]||'本题已填好。可以继续下一题或下载文件。';
  el('done').textContent='已完成 '+done+' / '+answers.length;
  el('bar').max=answers.length;el('bar').value=done;
  el('finish').disabled=done!==answers.length;
  el('remaining').disabled=done===answers.length;
  for(const [i,option] of [...el('jump').options].entries()){
    option.textContent=form.cases[i].id+(hints[i]?' · 待填':' · 已填');
  }
  const limit=active.choice==='single'?1:active.choice==='joint'?2:0;
  el('cause').hidden=!limit;
  el('cause').querySelector('legend').textContent='选择 '+limit+' 项线索';
  for(const box of document.querySelectorAll('fieldset input')){
    const checked=box.name==='choice'?active.choice===box.value:
      (box.name==='cause'?active.causes:active.next).includes(box.value);
    if(box.name==='cause')box.type=limit===1?'radio':'checkbox';
    box.checked=checked;
    box.disabled=box.name==='cause'&&limit===2&&!checked&&active.causes.length>=limit;
  }
  const marked=new Set(active.keys);
  for(const button of el('days').querySelectorAll('button')){
    button.setAttribute('aria-pressed',String(marked.has(button.dataset.row)));
  }
  el('key-title').textContent='关键记录 · '+active.keys.length+' / 8';
  const selected=el('keys');selected.replaceChildren();
  if(!active.keys.length)selected.textContent='在左侧或上方表格点选数据。';
  for(const key of active.keys){
    const r=item().rows.find(v=>v.id===key);
    const b=add(selected,'button',describe(r)+' ×');
    b.setAttribute('aria-label','移除 '+describe(r));
    b.onclick=()=>selectRecord(r);
  }
}
function edited(){
  revision++;
  note('更改仅保存在当前页面。重新载入前请下载草稿。');
  update();
}
let revision=0;
function selectRecord(r){
  const active=answer(),chosen=active.keys.includes(r.id);
  if(!chosen&&active.keys.length>=8){el('detail').textContent='已选 8 条记录，请先取消一条。';return}
  active.keys=chosen?active.keys.filter(k=>k!==r.id):[...active.keys,r.id];
  el('detail').textContent=(chosen?'已取消 · ':'已标记 · ')+describe(r)+' · '+r.source+
    ' · 更新 '+(r.updated??'未提供')+' · 获取 '+r.fetched;
  edited();
}
function describe(r){
  return r.date+' '+metricNames[r.metric]+' '+(r.value??'—')+(r.state==='ok'?'':' · '+stateNames[r.state])+' '+r.id;
}
function options(id,map){
  for(const [key,text] of Object.entries(map)){
    const label=add(el(id),'label'),input=add(label,'input');
    input.name=id;input.value=key;input.type=id==='choice'?'radio':'checkbox';
    label.append(document.createTextNode(text));
    input.onchange=()=>{
      const a=answer();
      if(id==='choice'){a.choice=key;a.causes=[]}
      else if(id==='cause'&&a.choice==='single'){a.causes=[key]}
      else{
        const field=id==='cause'?'causes':'next';
        a[field]=input.checked?[...a[field],key]:a[field].filter(k=>k!==key);
      }
      edited();
    };
  }
}
function draw(i){
  current=i;
  el('prev').disabled=i===0;el('next').disabled=i===form.cases.length-1;
  const {id,baseline,period,rows}=item();
  el('jump').value=id;
  el('dates').textContent='对照期 '+baseline.start+' 至 '+baseline.end+'\n观察期 '+period.start+' 至 '+period.end;
  el('detail').textContent='选择记录后，这里会显示来源代号与更新时间。';
  const summary=el('arithmetic');summary.replaceChildren();
  const left=descriptive(rows,baseline),right=descriptive(rows,period);
  for(const [key,title] of [['sales','日均件数'],['ordersPerVisit','支付订单 / 访客'],['unitsPerOrder','每单件数']]){
    const group=add(summary,'div');add(group,'strong',title);
    for(const [name,d] of [['对照',left],['观察',right]]){
      const v=d[key],percent=key==='ordersPerVisit';
      const shown=v.d?(v.n/v.d*(percent?100:1)).toFixed(2)+(percent?'%':''):'—';
      const line=add(group,'div',name+' '+shown+' ');
      add(line,'small',' · '+v.days+'/'+d.days+' 天');
    }
  }
  const body=el('days');body.replaceChildren();
  const byDay=new Map();
  for(const row of rows){
    if(!byDay.has(row.date))byDay.set(row.date,[]);
    byDay.get(row.date).push(row);
  }
  for(const window of [baseline,period]){
    for(let stamp=Date.parse(window.start);stamp<=Date.parse(window.end);stamp+=86400000){
      const date=new Date(stamp).toISOString().slice(0,10),tr=add(body,'tr');
      if(window===period)tr.className='current';
      const header=add(tr,'th',date);header.scope='row';
      add(header,'small',window===period?'观察':'对照');
      const daily=byDay.get(date)??[];
      for(const metric of Object.keys(metricNames)){
        const cell=add(tr,'td'),records=daily.filter(r=>r.metric===metric);
        if(!records.length){add(cell,'span',daily.length?'无记录':'缺报');continue}
        const conflicting=new Set(records.filter(r=>r.state==='ok').map(r=>r.value)).size>1;
        if(conflicting)add(cell,'span','冲突');
        for(const row of records){
          const text=(records.length>1?row.source+' · ':'')+(row.state==='ok'?String(row.value):
            (row.value===null?'':row.value+' ')+stateNames[row.state]);
          const b=add(cell,'button',text);
          b.className='cell'+(row.state!=='ok'||conflicting?' warn':'');
          b.title=describe(row)+' · '+row.source+' · 更新 '+(row.updated??'未提供')+' · 获取 '+row.fetched;
          b.setAttribute('aria-label',b.title+(conflicting?' · 冲突':''));
          b.dataset.row=row.id;b.dataset.state=row.state;
          b.onclick=()=>selectRecord(row);
        }
      }
    }
  }
  el('days').closest('.scroll').scrollTo(0,0);
  update();
}
for(const c of form.cases)add(el('jump'),'option',c.id).value=c.id;
el('jump').onchange=()=>draw(el('jump').selectedIndex);
el('baseline-start').onclick=()=>el('days').closest('.scroll').scrollTop=0;
el('period-start').onclick=()=>{
  const scroll=el('days').closest('.scroll');
  const first=el('days').querySelector('tr.current');
  scroll.scrollTop+=first.getBoundingClientRect().top-el('head').getBoundingClientRect().height-scroll.getBoundingClientRect().top-1;
};
el('prev').onclick=()=>draw(current-1);
el('next').onclick=()=>draw(current+1);
el('remaining').onclick=()=>{
  for(let i=1;i<=answers.length;i++){
    const n=(i+current)%answers.length;
    if(message(n)){draw(n);return}
  }
};
function save(final){
  const record={role:form.role,packet:form.packet,batch:form.batch,final,rows:answers};
  validateSheet(form,record,final);
  const blob=new Blob([JSON.stringify(record,null,2)],{type:'application/json'});
  const url=URL.createObjectURL(blob),link=add(document.body,'a');
  link.download='review-'+form.role+'-'+form.packet.slice(0,10)+'-'+(final?'final':'draft')+'.json';
  link.href=url;link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  note(final?'已请求下载正式标注。确认本地文件后再交给协调者。':'已请求下载草稿，保留文件可稍后恢复。');
}
el('draft').onclick=()=>save(false);el('finish').onclick=()=>save(true);
el('reload').onclick=()=>el('restore').click();
el('restore').onchange=async()=>{
  const file=el('restore').files[0];el('restore').value='';
  if(!file)return;
  const before=++revision;
  try{
    if(file.size>1048576)throw Error('草稿超过 1 MiB。');
    const data=parseUniqueJson(new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()));
    validateSheet(form,data,false);
    if(before!==revision)return;
    if(answers.some(r=>r.choice||r.keys.length||r.next.length)&&!confirm('恢复将替换当前填写的内容，是否继续？'))return;
    answers=form.cases.map(c=>data.rows.find(r=>r.id===c.id));
    draw(current);note('已恢复同一问卷的草稿。请核对后继续。');
  }catch(e){if(before===revision)note(e.message||'无法读取草稿。',true)}
};
const head=add(el('head'),'tr');
for(const name of ['日期',...Object.values(metricNames)])add(head,'th',name).scope='col';
options('choice',decisionNames);options('cause',causeNames);options('metric',metricNames);draw(0);
})();
