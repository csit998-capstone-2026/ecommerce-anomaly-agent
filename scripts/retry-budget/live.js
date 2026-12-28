function setupRetry(sheet){
  const anchor=document.getElementById('repair-review');
  if(!anchor||document.getElementById('retry-review'))return;
  const style=document.createElement('style');style.textContent=sheet;document.head.append(style);
  const box=document.createElement('details'),title=document.createElement('summary'),body=document.createElement('div');
  title.textContent='库存读取 · 第一次失败后，同样的费用该试哪条路？';
  box.id='retry-review';body.id='retry-lab';
  box.append(title,body);anchor.after(box);
  box.addEventListener('toggle',()=>{if(box.open&&!body.childElementCount)mountRetry(body,batches)});
}
