function installLedgerCheck(css){
  const byId=id=>document.getElementById(id);
  const link=byId('followup-register'),ops=byId('operations');
  if(!ops||!link||byId('ledger-alert'))return;
  const style=document.createElement('style');style.textContent=css;document.head.append(style);
  const status=byId('api-status');
  function scopeLabel(){
    const text=status.lastChild;
    if(text?.nodeType===Node.TEXT_NODE&&text.data.includes('本地服务'))text.data=text.data.replace('本地服务','诊断');
  }
  new MutationObserver(scopeLabel).observe(status,{childList:true});scopeLabel();
  function element(name,id,text){
    const el=document.createElement(name);
    el.id='ledger-'+id;
    if(text)el.textContent=text;
    return el;
  }
  const notice=element('aside','alert'),label=element('p','label');
  label.setAttribute('role','status');
  notice.setAttribute('aria-label','跟进台账连接');
  const retry=element('button','check','重新核对台账'),dismiss=element('button','dismiss','收起');
  retry.type=dismiss.type='button';
  notice.hidden=true;dismiss.hidden=true;
  notice.append(label,retry,dismiss);byId('pending-receipts').before(notice);
  const hint=element('p','register-hint');hint.hidden=true;
  const scope=byId('result-overview').querySelector('.scope-bar');
  scope.before(hint);
  const readout=element('p','readout','正在核对台账统计…');
  byId('operations-stamp').parentElement.before(readout);
  function busy(value){
    retry.setAttribute('aria-busy',String(value));
    retry.setAttribute('aria-disabled',String(value));
    retry.textContent=value?'核对中…':'重新核对台账';
    readout.setAttribute('aria-busy',String(value));
  }
  let unclear=false,manual=false;
  const watcher=makeWatcher(signal=>probeLedger(fetch,signal),(current,ms)=>{
    busy(false);
    const title=readMessage(current);
    const stamp=new Date(ms).toLocaleTimeString('zh-CN',{hour12:false});
    const next=current.state!=='ok',canRead=!next||current.state==='full';
    notice.dataset.state=readout.dataset.state=current.state;
    const summary=canRead?
      '本机 '+current.items+' / '+current.max+' 项，未办结 '+current.open+' 项，'+current.events+' 条处理记录。本次启动暂忙 '+current.busy+' 次，存储异常 '+current.errors+' 次。':
      '上次统计已撤下。';
    const restored=canRead&&(current.reopened||current.uncertain)?
      ' 重新连接 '+current.reopened+' 次，自动重读成功 '+current.retriedReads+' 次，提交时中断 '+current.uncertain+' 次。':'';
    readout.textContent='跟进台账　'+stamp+' 核对　'+(canRead?'已读统计。':title)+summary+restored+' 保存是否完成请核对回执。';
    const help=canRead?'':' 请先下载报告。保存中断时，先核对回执再决定是否重试。';
    const recovery=!next&&(unclear||manual||!notice.hidden);
    label.textContent=title+help+(recovery?'。已于 '+stamp+' 读取统计，保存结果仍需核对。':'');
    hint.textContent=title+help;
    hint.hidden=!next;
    if(next){
      link.setAttribute('aria-describedby',hint.id);
      if(document.activeElement===dismiss)retry.focus({preventScroll:true});
    }else link.removeAttribute('aria-describedby');
    notice.hidden=!next&&!recovery;
    dismiss.hidden=next;
    unclear=next;manual=false;
  });
  function run(force=false){
    if(document.hidden)return;
    return watcher.run(force);
  }
  retry.addEventListener('click',()=>{
    if(retry.getAttribute('aria-busy')==='true')return;
    manual=true;busy(true);void run(true);
  });
  dismiss.addEventListener('click',()=>{
    if(unclear)return;
    notice.hidden=true;
    const active=document.querySelector('.side-nav a.active');
    active?.focus({preventScroll:true});
  });
  function pause(){watcher.pause();busy(false)}
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();else void run()});
  window.addEventListener('pagehide',pause);
  window.addEventListener('pageshow',e=>{if(e.persisted)void run()});
  ops.addEventListener('toggle',()=>{if(ops.open)void run(true)});
  byId('operations-refresh').addEventListener('click',()=>{void run(true)});
  link.addEventListener('focus',()=>{void run()});
  byId('followup-link').addEventListener('focus',()=>{void run()});
  new MutationObserver(()=>{if(!link.hidden&&link.hasAttribute('href'))void run(true)})
    .observe(link,{attributes:true,attributeFilter:['href']});
  void run();
}
