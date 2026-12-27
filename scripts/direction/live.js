export function attachToWorkbench(inspect,compute,display,styleText){
  const $=selector=>document.querySelector(selector);
  const style=document.createElement('style');style.textContent=styleText;document.head.append(style);
  document.documentElement.classList.add('local-desk');
  function destination(id,label,host){
    const a=document.createElement('a');
    a.id=id;a.textContent=label;a.title=label+'（在新标签页打开）';
    a.rel='noopener';a.target='_blank';a.href='/followup';
    host.append(a);return a;
  }
  destination('followup-link','跟进台账',$('.side-nav'));
  const link=destination('followup-register','登记跟进',$('.report-shortcuts'));
  const report=$('#result-download'),section=$('#result-overview');
  const box=document.createElement('details'),toggle=document.createElement('summary'),body=document.createElement('div');
  box.id='direction-review';toggle.textContent='单一解释复核';
  const note=document.createElement('span');note.textContent='核对访客、支付与库存';
  toggle.append(note);box.append(toggle,body);$('#visitor-sheet').after(box);
  function dates(target){
    const [start,end]=$(target).textContent.split(' 至 ').map(x=>x.replaceAll('/','-'));
    if(!start||!end)return {};
    return {start,end:end.length===5?start.slice(0,5)+end:end};
  }
  function current(){
    const raw=report.getAttribute('href');
    const url=raw&&URL.canParse(raw,location.href)?new URL(raw,location.href):null;
    if(!url||url.origin!==location.origin||url.search||url.hash||url.username||url.password)return null;
    const href=url.pathname;
    const id=href&&/^\/api\/runs\/(run-[a-f0-9-]{36})\/report$/.exec(href)?.[1];
    if(!id||section.hidden||$('#run-identity-id').textContent!==id)return null;
    return {href,id,version:$('#run-identity-version').textContent,sku:$('#scope-sku').textContent,
      store:$('#scope-store').textContent,before:dates('#scope-baseline'),after:dates('#scope-anomaly'),
      outcome:section.dataset.outcome};
  }
  const listeners=new Set();
  let context,controller,complete=false;
  function update(){
    const next=current();
    if(context!==undefined&&JSON.stringify(next)===JSON.stringify(context))return;
    context=next;
    for(const callback of listeners)callback();
    link.hidden=!next;
    if(next)link.href='/followup#run/'+next.id;
    else link.removeAttribute('href');
    controller?.abort();controller=null;complete=false;
    box.open=false;box.hidden=next?.outcome!=='investigate';
    body.replaceChildren();body.classList.remove('dr-detail');body.removeAttribute('aria-busy');
  }
  async function read(){
    if(!context||complete||controller||!box.open||box.hidden)return;
    const snapshot=context,token=new AbortController();
    const same=()=>controller===token&&JSON.stringify(snapshot)===JSON.stringify(current());
    controller=token;body.setAttribute('aria-busy','true');
    const status=document.createElement('p');status.className='dr-stop';
    status.setAttribute('role','status');status.textContent='正在核对本次报告…';body.replaceChildren(status);
    try{
      const res=await fetch(snapshot.href,{cache:'no-store',redirect:'error',signal:AbortSignal.any([token.signal,AbortSignal.timeout(8000)])});
      if(!res.ok)throw Error();
      const data=await res.json();
      if(!same())return;
      display(body,inspect(data,compute,snapshot));complete=true;
    }catch{
      if(!same())return;
      status.textContent='没有核对到当前版本的报告。请检查连接或回到任务记录。';
      const retry=document.createElement('button');retry.className='dr-retry';retry.type='button';retry.textContent='重试核对';
      retry.onclick=()=>{toggle.focus({preventScroll:true});void read()};
      body.replaceChildren(status,retry);
    }finally{
      if(controller===token){controller=null;body.removeAttribute('aria-busy')}
    }
  }
  const changes=new MutationObserver(update);
  changes.observe(report,{attributes:true,attributeFilter:['href']});
  changes.observe(section,{attributes:true,attributeFilter:['hidden','data-outcome']});
  for(const key of ['#run-identity-id','#run-identity-version','#scope-store','#scope-sku','#scope-baseline','#scope-anomaly'])
    changes.observe($(key),{subtree:true,characterData:true,childList:true});
  box.addEventListener('toggle',()=>void read());
  update();
  return {current,subscribe:fn=>listeners.add(fn)};
}
