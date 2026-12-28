function attachRecheck(reportSource,sample,css){
  const style=psEl('style',css);document.head.append(style);
  const dialog=psId(psEl('dialog'),'dialog');
  const top=psEl('header','','ps-top');
  const title=psId(psEl('h2','后续销量复查'),'heading');
  title.tabIndex=-1;dialog.setAttribute('aria-labelledby',title.id);
  const host=psEl('div');
  top.append(title,psAction('close','关闭',()=>dialog.close(),'ps-button'));
  dialog.append(top,host);document.body.append(dialog);
  const ui=salesEditor(host,sample);
  let active=null,controller=null;
  const archive=psAction('from-saved','用已存报告复查销量',()=>open(null),'ps-link');
  const here=psAction('from-current','复查后续销量',()=>{
    const task=reportSource.current();
    if(task)open(task);
  },'ps-link');
  for(const button of [archive,here])button.setAttribute('aria-haspopup','dialog');
  const invitation=psEl('div','','ps-invite');
  invitation.append(psEl('span','有新的日报？'),here);
  document.querySelector('#next-step').after(invitation);
  document.querySelector('#history .panel-header > div').append(archive);
  function cancel(){
    controller?.abort();controller=null;active=null;ui.clear();
  }
  function open(task){
    cancel();active=task;dialog.showModal();dialog.scrollTop=0;title.focus({preventScroll:true});
    if(!task)return;
    controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]);
    void ui.fromTask(async()=>{
      try{
        const res=await fetch(task.href,{cache:'no-store',signal,redirect:'error'});
        if(!res.ok)throw Error();
        const blob=await res.blob();
        const text=await readMeasured(blob,'report');
        if(!dialog.open||active!==task||!matches(task))throw Error();
        return text;
      }catch{
        throw Error('无法读取这份任务，请检查连接，或选择已下载的完整报告。');
      }
    },task);
  }
  function matches(task){
    return JSON.stringify(reportSource.current())===JSON.stringify(task);
  }
  function changed(){
    const item=reportSource.current();
    invitation.hidden=!item||item.outcome==='normal'||item.outcome==='incomparable';
    if(dialog.open&&active&&!matches(active)){cancel();dialog.close()}
  }
  dialog.addEventListener('close',()=>{if(!dialog.open)cancel()});
  window.addEventListener('hashchange',()=>{if(dialog.open)dialog.close()});
  window.addEventListener('pagehide',()=>{if(dialog.open)dialog.close();cancel()});
  reportSource.subscribe(changed);changed();
}
