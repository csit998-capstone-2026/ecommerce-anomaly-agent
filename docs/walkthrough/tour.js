'use strict';
const get=selector=>document.querySelector(selector);
const frames=JSON.parse(get('#frames').textContent);
const menu=get('select'),pic=get('#picture'),modal=get('dialog');
const headings=new Map();
let current=0;
for(const [i,f] of frames.entries()){
  const group=f.section||'软件演示';
  menu.add(new Option(String(i+1).padStart(2,'0')+'  '+f.title,String(i)));
  if(headings.has(group))continue;
  const button=document.createElement('button');
  const order=document.createElement('span');
  order.textContent=String(headings.size+1).padStart(2,'0');
  button.append(order,group);
  button.addEventListener('click',()=>show(i));
  headings.set(group,button);
  get('#chapters').append(button);
}
function show(n){
  current=Math.max(0,Math.min(n,frames.length-1));
  const f=frames[current];
  menu.value=String(current);
  for(const [group,button] of headings){
    if((f.section||'软件演示')===group)button.setAttribute('aria-current','step');
    else button.removeAttribute('aria-current');
  }
  get('h1').textContent=f.title;
  get('#note').textContent=f.text;
  get('#counter').textContent=(current+1)+' / '+frames.length;
  pic.src=f.image;
  pic.alt=f.title+'。'+f.text;
  get('#previous').disabled=current===0;
  get('#next').disabled=current===frames.length-1;
}
menu.addEventListener('change',()=>show(Number(menu.value)));
get('#next').onclick=()=>show(current+1);
get('#previous').onclick=()=>show(current-1);
let initiator=pic;
get('#zoom').onclick=pic.onclick=event=>{
  initiator=event.currentTarget;
  get('#detail-caption').textContent=frames[current].title;
  const detail=get('#detail');
  detail.src=pic.src;detail.alt=pic.alt;
  modal.showModal();
  get('#detail-scroll').scrollTo(0,0);
};
get('#close').onclick=()=>modal.close();
modal.onclose=()=>initiator.focus({preventScroll:true});
document.addEventListener('keydown',event=>{
  if(event.target===menu||modal.open||event.altKey||event.ctrlKey||event.metaKey)return;
  if(event.key==='ArrowLeft')show(current-1);
  if(event.key==='ArrowRight')show(current+1);
  if(['Enter',' '].includes(event.key)&&event.target===pic){
    event.preventDefault();pic.click();
  }
});
show(0);
