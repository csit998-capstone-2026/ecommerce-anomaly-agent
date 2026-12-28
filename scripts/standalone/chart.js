const byId=id=>document.getElementById(id);
const el=(tag,word,cls)=>{
  const e=document.createElement(tag);
  if(word!=null)e.textContent=String(word);
  if(cls)e.className=cls;
  return e;
};
const write=(id,text)=>{byId(id).textContent=text};
const show=(id,visible)=>{byId(id).hidden=!visible};
const on=(id,listener)=>byId(id).addEventListener('click',listener);
const amount=(number,digits=2)=>Number.isFinite(number)?number.toLocaleString('zh-CN',{maximumFractionDigits:digits}):'暂无';
const shortDate=date=>date.slice(5).replace('-','/');
const percent=ratio=>{
  if(!Number.isFinite(ratio))return '不可比';
  if(ratio===0)return '0%';
  const absolute=100*Math.abs(ratio);
  const shown=absolute.toFixed(1);
  if(shown==='0.0')return (ratio>0?'涨幅':'降幅')+'不足 0.1%';
  if(ratio<0&&absolute<10&&shown==='10.0')return '降幅不足 10%';
  return (ratio<0?'−':'+')+shown+'%';
};
const stateHint={missing:'缺报',error:'读取失败',conflict:'有冲突',stale:'已过期'};
function measured(n,state,unit=''){
  if(n==null)return stateHint[state]??'未读取';
  return amount(n)+unit+(state==='partial_stale'||state==='partial'?'*':'');
}

// The same zero-origin chart draws the actual selected days or the opening sample.
// A gap ends a line, including a gap between non-adjacent comparison periods.
function drawSales(host,points,begin,focus,announce){
  host.replaceChildren();
  const header=el('div',null,'row chart-title');
  header.append(el('b','每日成交件数'),el('span','蓝色为对照期，青色为观察期','muted'));
  host.append(header);
  if(!points.length||!points.some(p=>Number.isFinite(p[1]))){
    host.append(el('p','没有可绘制的有效销量。','muted'));return;
  }
  const max=Math.max(1,...points.map(p=>p[1]??0));
  const top=Math.ceil(max/(10**Math.floor(Math.log10(max))))*10**Math.floor(Math.log10(max));
  const width=500,height=184,y0=146,base=42,last=475;
  const x=i=>base+(last-base)*(points.length===1?.5:i/(points.length-1));
  const y=n=>y0-(n/top)*(y0-17);
  const node=(tag,attrs,value)=>{
    const a=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for(const [key,v] of Object.entries(attrs))a.setAttribute(key,String(v));
    if(value!=null)a.textContent=value;
    return a;
  };
  const svg=node('svg',{viewBox:'0 0 '+width+' '+height,role:'img','aria-label':'按记录日期排列的每日成交件数，纵轴从零起，空值不连线。'});
  const axis=(n,pos)=>{
    if(n>9999)return n.toLocaleString('zh-CN',{notation:'compact',maximumSignificantDigits:2});
    return n.toLocaleString('zh-CN',{maximumFractionDigits:1});
  };
  for(const v of [0,top/2,top]){
    svg.append(node('line',{x1:base,x2:last,y1:y(v),y2:y(v),stroke:'#dce4ef'}),
      node('text',{x:base-8,y:y(v)+4,'text-anchor':'end'},axis(v)));
  }
  const cut=points.findIndex(p=>p[0]>=begin);
  const labels=[0,points.length-1];
  if(cut>0&&x(cut)-base>75&&last-x(cut)>75)labels.push(cut);
  for(const i of new Set(labels))svg.append(node('text',{x:x(i),y:174,'text-anchor':'middle'},shortDate(points[i][0])));
  if(cut>0){
    const px=(x(cut-1)+x(cut))/2;
    svg.append(node('line',{x1:px,x2:px,y1:5,y2:y0,stroke:'#8193ae','stroke-dasharray':'4 5'}));
  }
  points.forEach(([day,v],i)=>{
    if(!Number.isFinite(v))return;
    const c=day<begin?'#325cc8':'#087c77',prev=points[i-1];
    if(prev&&Number.isFinite(prev[1])&&Date.parse(day)-Date.parse(prev[0])===86400000)
      svg.append(node('line',{x1:x(i-1),y1:y(prev[1]),x2:x(i),y2:y(v),stroke:c,'stroke-width':3,'stroke-linecap':'round'}));
  });
  points.forEach(([day,v],i)=>{
    if(!Number.isFinite(v))return;
    const dot=node('circle',{cx:x(i),cy:y(v),r:points.length>120?1.5:4,fill:day<begin?'#325cc8':'#087c77',stroke:'white','stroke-width':points.length>120?0:1});
    dot.append(node('title',{},day+' 成交 '+amount(v)+' 件'));svg.append(dot);
  });
  host.append(svg);
  if(!announce)return;
  const pointer=node('line',{y1:5,y2:y0,stroke:'#344663','stroke-dasharray':'2 4'});
  const marker=node('circle',{r:6,fill:'#fff',stroke:'#132e5c','stroke-width':3});
  svg.append(pointer,marker);
  const range=el('input');
  range.type='range';range.min='0';range.max=String(points.length-1);
  range.setAttribute('aria-label','选择一天查看读数');
  function select(value){
    const i=Math.min(points.length-1,Math.max(0,value));
    range.value=String(i);
    pointer.setAttribute('x1',String(x(i)));pointer.setAttribute('x2',String(x(i)));
    marker.setAttribute('cx',String(x(i)));marker.setAttribute('cy',String(y(points[i][1]??0)));
    marker.setAttribute('visibility',points[i][1]==null?'hidden':'visible');
    range.setAttribute('aria-valuetext',announce(i));
  }
  range.addEventListener('input',()=>select(Number(range.value)));
  svg.classList.add('interactive');
  svg.addEventListener('click',e=>{
    const box=svg.getBoundingClientRect();
    const px=(e.clientX-box.left)/box.width*width;
    select(Math.round((px-base)/(last-base)*(points.length-1)));
  });
  host.append(range);
  select(points.findIndex(([day])=>day===(focus||begin)));
}
