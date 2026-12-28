'use strict';
const find=id=>document.getElementById(id);
const ledger=JSON.parse(find('ledger').textContent);
const modules=ledger.modules;
const tabList=find('tabs');
const picker=find('condition');
function el(tag,text,css){
  const element=document.createElement(tag);
  if(text!==undefined)element.textContent=text;
  if(css)element.className=css;
  return element;
}
const format=x=>typeof x==='number'?x.toLocaleString('zh-CN',{maximumFractionDigits:4}):x;
const ref=id=>'eval/results/'+id+'.json';
const commands={'market-confirmation':'node scripts/market-study.ts --reproduce','repair-study':'node scripts/repair-study.ts --check','completion-study':'node scripts/completion-study.ts --check',
  'packet-study':'node scripts/packet-study.ts --check','paired-routing-study':'node scripts/paired-routing-study.ts --check'};
const labelHeader=(v)=>['情景','条件数',v.rows[v.base][0],v.rows[v.pick][0],'改动后未答对'];
const codeOf=n=>'M'+(n+1);
function matrix(target,columns,rows,chosen){
  const header=el('thead'),top=el('tr'),body=el('tbody');
  for(const text of columns){
    const cell=el('th',text);cell.scope='col';top.append(cell);
  }
  header.append(top);
  rows.forEach((row,index)=>{
    const tr=el('tr');
    if(chosen===index)tr.className='selected';
    if(target.id==='scenarios'&&row[3]<row[2])tr.className='regression';
    for(const [i,x] of row.entries()){
      const cell=el(i===0?'th':'td',format(x));
      if(i===0)cell.scope='row';
      tr.append(cell);
    }
    body.append(tr);
  });
  target.replaceChildren(header,body);
}
function chart(v){
  find('chart-name').textContent=v.columns[v.axis];
  find('direction').textContent=v.lower?'越少越好':v.id==='denied'?'应全部隔离':'越多越好';
  const selected=[v.rows[v.base],v.rows[v.pick]];
  const max=v.max??Math.max(1,...v.rows.map(r=>parseFloat(r[v.axis])));
  const blocks=selected.map(row=>{
    const line=el('div',undefined,'barpair'),title=el('div',undefined,'row');
    const value=row[v.axis];
    title.append(el('span',row[0]),el('strong',format(value)+(v.max?' / '+format(v.max):'')));
    const track=el('div',undefined,'track'),fill=el('i');
    fill.style.width=(100*parseFloat(value)/max)+'%';
    track.setAttribute('aria-hidden','true');track.append(fill);line.append(title,track);
    return line;
  });
  find('bars').replaceChildren(...blocks);
}
function showSource(v){
  find('source').replaceChildren(el('code',ref(v.source)),el('code','SHA-256 '+ledger.sources[v.source]),
    el('code',commands[v.source]||'npm run check:operator'),el('code','node scripts/defense-board.ts --check'));
}
const tableView=find('matrix').parentElement;
function sizeNote(){
  find('scroll-note').hidden=tableView.scrollWidth<=tableView.clientWidth+1;
}
new ResizeObserver(sizeNote).observe(tableView);
let current;
function display(){
  const [id,key]=location.hash.slice(1).split('/');
  const section=modules.find(m=>m.id===id)||modules[0];
  const view=section.views.find(v=>v.id===key)||section.views[0];
  const changed=current?.section!==section;
  current={section,view};
  if(changed){
    for(const button of tabList.children){
      const selected=button.id==='tab-'+section.id;
      button.setAttribute('aria-selected',String(selected));
      button.tabIndex=selected?0:-1;
    }
    find('comparison').setAttribute('aria-labelledby','tab-'+section.id);
    picker.replaceChildren(...section.views.map(v=>new Option(v.condition,v.id)));
    find('breakdown').open=false;
  }
  picker.value=view.id;
  find('person').textContent=section.id.toUpperCase()+' · '+section.owner;
  for(const name of ['kind','takeaway','caveat','method','scope'])find(name).textContent=view[name];
  find('kind').classList.toggle('candidate',view.kind.includes('未启用'));
  find('question').textContent=view.heading;
  chart(view);
  matrix(find('matrix'),view.columns,view.rows,view.pick);
  tableView.scrollLeft=0;
  sizeNote();
  find('breakdown').hidden=!view.details;
  if(view.details)matrix(find('scenarios'),labelHeader(view),view.details);
  else find('scenarios').replaceChildren();
  showSource(view);
  find('comparison').dataset.condition=view.id;
}
function navigate(section,view){
  const hash='#'+section.id+'/'+(view||section.views[0]).id;
  if(location.hash!==hash)location.hash=hash;
  display();
}
for(const [index,m] of modules.entries()){
  const button=el('button');
  button.id='tab-'+m.id;
  button.type='button';
  button.setAttribute('role','tab');
  button.setAttribute('aria-controls','comparison');
  button.setAttribute('aria-label',codeOf(index)+' '+m.name+' '+m.owner);
  const body=el('span');body.append(el('b',m.name),el('small',m.owner));
  button.append(el('i',codeOf(index)),body,el('em',m.short));
  button.addEventListener('click',()=>{if(current.section!==m)navigate(m)});
  button.addEventListener('keydown',event=>{
    const n=modules.length;
    const next={ArrowLeft:(index+n-1)%n,ArrowRight:(index+1)%n,Home:0,End:n-1}[event.key];
    if(!Number.isInteger(next))return;
    event.preventDefault();
    find('tab-'+modules[next].id).focus();
    navigate(modules[next]);
  });
  tabList.append(button);
}
picker.addEventListener('change',()=>navigate(current.section,current.section.views.find(v=>v.id===picker.value)));
window.addEventListener('hashchange',display);
find('version').textContent='归档索引 '+ledger.digest.slice(0,12);
find('print').addEventListener('click',()=>window.print());

function csvCell(field){
  if(typeof field==='number')return String(field);
  const s=String(field);
  return '"'+(/^[\s]*[=+@-]/.test(s)?"'":'')+s.replaceAll('"','""')+'"';
}
find('csv').addEventListener('click',()=>{
  const {section:s,view:v}=current;
  const lines=[['模块',s.id.toUpperCase(),s.name,s.owner],['条件',v.condition,v.kind],['问题',v.heading],
    ['范围',v.scope],['结论',v.takeaway],['限制',v.caveat],['原始文件',ref(v.source)],
    ['SHA-256',ledger.sources[v.source]],[],v.columns,...v.rows];
  if(v.details)lines.push([],labelHeader(v),...v.details);
  const href=URL.createObjectURL(new Blob(['\ufeff'+lines.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n'],
    {type:'text/csv;charset=utf-8'}));
  const link=el('a');link.href=href;link.download='csit998-'+s.id+'-'+v.id+'.csv';
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(href),1500);
});

function paper(){
  const titles=['从任务执行到证据选择','从异常排序到定向补查'];
  const notes=[
    '分别比较相同输入下的故障恢复、证据覆盖与工具选路成本。',
    '先看 48 个商品的规则情景，再用另 96 个商品检验下单波动。分开报告两组结果。'];
  const edges=[
    '94 组无法可靠恢复的条件全部隔离。当前四节点图没有观察到关键路径加速。',
    '在 16 Token 下三种方法都无法同时保留双方证据。引用覆盖无法替代回答质量。',
    '98% 是规划目标。共同故障分组仍在试验，错误合并来源可能降低成功率。',
    '此处只改时序判断。提价晚于销量初跌时，不能据此判定早先的下降由涨价引起。',
    '公开交易已知日的遮盖试验中，按日期需查 1,605 次，动态顺序为 1,467 次。只遮盖观察期首尾时多查 1 次。'];
  for(const page of [0,1]){
    const sheet=el('div',undefined,'sheet'),head=el('header');
    head.append(el('small','CSIT998   /   电商经营异常诊断系统                                     五模块实验复核'),
      el('h1',titles[page]),el('p',notes[page]));
    sheet.append(head);
    for(const i of page===0?[0,1,2]:[3,4]){
      const mod=modules[i],v=mod.views[0];
      const part=el('section'),title=el('h2',codeOf(i)+'　'+mod.name);
      title.prepend(el('span',mod.owner));
      const line=el('div',undefined,'numbers');
      const value=n=>v.rows[n][0]+' '+format(v.rows[n][v.axis]);
      line.append(el('strong',v.columns[v.axis]+'　'+value(v.base)+'  /  '+value(v.pick)),el('br'),v.takeaway);
      const scope=v.scope.endsWith('。')?v.scope:v.scope+'。';
      const method=el('p',v.method);
      method.prepend(el('b',v.condition+'　'));
      part.append(title,method,line,el('p',scope+' '+edges[i],'notes'),el('p',ref(v.source),'ref'));
      sheet.append(part);
    }
    if(page===1){
      const combined=modules[3].views.find(v=>v.id==='combined');
      const part=el('section');
      part.append(el('h2','合并效果与证据边界'),el('p','原流程的正确决定为 '+combined.rows[0][1]+
        ' / 960，两项改动合用后为 '+combined.rows[3][1]+' / 960。'+combined.caveat),
        el('p','随机下单的 1,248 例另算。M4 同读六项时答对 911 → 956 例。M5 最多补查 4 次，两种顺序都答对 950 例，均有 114 次错误强判断。自适应少读 26 次。'),
        el('p',ref('market-confirmation'),'ref'),
        el('p','以上数据来自内部合成、受控故障与公开交易回放。重复条件不增加独立商品数。没有真实店铺的根因标签或线上收益数据。'),
        el('p','复核条件与逐项来源见 offline/defense-board.html。','notes'),
        el('p','公开交易来源为 Chen, D. (2015), Online Retail, UCI · DOI 10.24432/C5BW33 · CC BY 4.0。','notes'));
      sheet.append(part);
    }
    const footer=el('footer');
    footer.append(el('span','归档索引 '+ledger.digest.slice(0,12)),el('span','0'+(page+1)+'  /  02'));
    sheet.append(footer);
    find('printout').append(sheet);
  }
}
paper();
display();
