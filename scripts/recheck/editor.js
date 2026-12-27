// One instance per reader. Files and derived daily rows are never saved in the browser.
function salesEditor(root,sample){
  let token=0,ref=null,data=null,answer=null,mode='';
  const el=psEl,key=psId,btn=psAction;
  root.classList.add('ps-shell');
  const live=key(el('p','','ps-alert'),'status');
  live.setAttribute('role','status');live.setAttribute('aria-atomic','true');
  function issue(copy=''){live.textContent=copy}
  function file(id,kind,title,load){
    const input=key(el('input'),id);
    input.type='file';input.hidden=true;input.accept=kind;input.setAttribute('aria-label',title);
    input.onchange=()=>{
      const item=input.files?.[0];input.value='';
      if(item)void load(item);
    };
    return input;
  }
  const first=file('report','.json','选择原报告 JSON',f=>begin('file',()=>readMeasured(f,'report')));
  const later=file('daily','.csv','选择后续日报 CSV',f=>importDaily(f));
  const welcome=key(el('section','','ps-card ps-welcome'),'intro');
  const launch=el('div','','ps-actions');
  launch.append(btn('choose','选择报告 JSON',()=>first.click(),'ps-button ps-primary'),
    btn('demo','试用合成示例',()=>begin('demo',()=>sample.report)));
  welcome.append(el('h3','已有一份销量下降的报告？'),
    el('p','打开单个商品的完整报告，再选择同一商品的后续日报。服务重启后，也能用之前下载的文件复查。'),
    launch,el('p','需要原对照期和观察期各有 1 至 8 个整周。文件仅在本页读取，关闭即清除。','ps-note'));
  const scope=key(el('section','','ps-card ps-scope'),'scope');
  const reset=btn('reset','更换报告',()=>{clear();launch.firstElementChild.focus()},'ps-link');
  const product=el('h3'),source=el('span','','ps-tag');
  const idLine=el('div','','ps-line'),what=el('div','','ps-title');
  what.append(source,product);idLine.append(what,reset);
  const period=el('div','','ps-periods'),more=el('details');
  const identity=el('p','','ps-note');
  more.append(el('summary','核对编号与来源'),identity);
  scope.append(idLine,period,more);
  const step=key(el('section','','ps-card ps-step'),'step');
  const dailyHead=el('div','','ps-line'),heading=el('h3','选择后续日报');
  const pick=btn('pick','选择日报 CSV',()=>later.click());
  dailyHead.append(heading,pick);
  const blank=key(el('a','下载四列空表','ps-download'),'template');
  blank.href='data:text/csv;charset=utf-8,'+encodeURIComponent('\uFEFF门店 ID,商品 SKU,日期,成交件数\r\n');
  blank.download='复查日报模板.csv';
  const tips=el('p','','ps-note');
  const controls=key(el('div','','ps-controls'),'controls');
  const input=(id,title)=>{
    const date=key(el('input'),id);date.type='date';date.autocomplete='off';
    const label=el('label',title);label.append(date);
    date.oninput=change;date.onchange=change;
    return {date,label};
  };
  const a=input('start','复查起日'),b=input('settled','结算截止日');
  const dates=el('div','','ps-dates');dates.append(a.label,b.label);
  const coverage=key(el('p','','ps-note'),'coverage');
  const verify=el('label','','ps-verify'),confirm=key(el('input'),'confirm');
  confirm.type='checkbox';confirm.autocomplete='off';confirm.onchange=()=>{run.disabled=!confirm.checked;if(run.disabled)revoke()};
  const agree=el('span');
  verify.append(confirm,agree);
  const run=btn('run','复查两周销量',commit,'ps-button ps-primary');
  const bar=el('div','','ps-confirm');bar.append(verify,run);
  controls.append(dates,coverage,bar);
  step.append(dailyHead,tips,blank,controls);
  const result=key(el('section','','ps-card ps-answer'),'result');
  const foot=el('p','本机只读 · 不会提交经营数据、恢复历史任务或更新台账。','ps-foot');
  root.replaceChildren(first,later,welcome,scope,step,live,result,foot);
  const today=()=>{
    const t=new Date();
    return [t.getFullYear(),t.getMonth()+1,t.getDate()].map(x=>String(x).padStart(2,'0')).join('-');
  };
  const yesterday=()=>dateKey(dateMs(today())-dayLength);
  function endPrint(){
    if(document.getElementById('post-paper')){
      document.getElementById('post-paper').remove();document.body.classList.remove('ps-printing');
    }
  }
  function revoke(){
    answer=null;result.hidden=true;result.removeAttribute('data-status');result.replaceChildren();endPrint();
  }
  function resetDaily(){
    data=null;blank.hidden=false;controls.hidden=true;
    a.date.value='';b.date.value='';coverage.textContent='';
    confirm.checked=false;run.disabled=true;
    heading.textContent='选择后续日报';pick.textContent='选择日报 CSV';pick.hidden=false;
    revoke();
  }
  function clear(){
    token++;mode='';ref=null;
    first.value='';later.value='';resetDaily();blank.hidden=false;scope.hidden=true;step.hidden=true;welcome.hidden=false;
    more.open=false;identity.textContent='';source.textContent='';product.textContent='';tips.textContent='';
    period.replaceChildren();issue();
  }
  function label(){
    if(mode==='demo')return '合成演练';
    const kind=ref.synthetic===true?'合成数据':ref.synthetic===false?'自报经营数据':'性质未声明';
    return (mode==='current'?'当前任务':'已存报告')+' · '+kind;
  }
  function showScope(){
    welcome.hidden=true;scope.hidden=false;step.hidden=false;
    source.textContent=label();product.textContent=ref.storeId+' / '+ref.skuId;
    for(const [name,w,mean] of [['对照',ref.baselineWindow,psMean(ref.total,7*ref.weeks)],
      ['观察',ref.anomalyWindow,psMean(ref.recent,ref.priorDays)]]){
      const row=el('div');row.append(el('span',name+' '+w.start+' 至 '+w.end),el('b','日均 '+mean+' 件'));period.append(row);
    }
    identity.textContent='原任务 '+ref.runId+'。输入版本 '+ref.inputVersion+'。仅核对文件内容，来源未经认证。';
    tips.textContent='选择含门店 ID、商品 SKU、日期、成交件数的 UTF-8 日报，最多 1 MiB。请提供 '+ref.first+' 或之后的记录。';
  }
  async function begin(type,load,expected){
    clear();const ticket=token;
    issue('正在核对原报告…');
    try{
      const text=await load();
      if(ticket!==token)return;
      ref=readPrior(text,expected);mode=type;showScope();issue();
      if(type==='demo'){useDaily(sample.daily,true);pick.hidden=true}
      if(!scope.hidden)scope.scrollIntoView({block:'nearest'});
    }catch(error){
      if(ticket!==token)return;
      clear();issue(error instanceof Error?error.message:'报告读取失败，请重新选择。');
    }
  }
  async function importDaily(file){
    if(!ref||mode==='demo')return;
    const ticket=++token;resetDaily();issue('正在核对商品与营业日期…');
    try{
      const text=await readMeasured(file,'csv');
      if(ticket===token)useDaily(text,false);
    }catch(error){
      if(ticket!==token)return;
      resetDaily();issue(error instanceof Error?error.message:'日报读取失败，请重新选择。');
    }
  }
  function useDaily(text,example){
    data=readLater(text,ref);blank.hidden=true;
    controls.hidden=false;heading.textContent=example?'合成复查日报':'复查时段';
    pick.textContent='更换日报';
    tips.textContent=example?'示例按 2 月 15 日开始，试着把起日改到 2 月 22 日。':
      '从起日算 14 天。按实际复查计划选日期，截止日只填已完整结算的日期，最晚到本机昨天。';
    const limit=yesterday();
    a.date.min=ref.first;a.date.max=limit;a.date.value=ref.first;
    b.date.max=limit;b.date.value=data.end<limit?data.end:limit;
    agree.textContent=example?'我了解这是合成演练，按所选日期复查。':
      '已核实同一商品、件数口径与结算截止日。';
    change();
  }
  function receipt(){
    const x=recheckPeriod(ref,a.date.value),m=coverageOf(data,x.start,x.end,b.date.value);
    const same=m.checked?'已核对 '+m.checked+' 天重叠销量':'无重叠日期，无法交叉核对';
    return '使用 '+x.start+' 至 '+x.end+'，跳过 '+x.skipped+' 天。区间内 '+m.inside+
      ' 行，区间外 '+m.outside+' 行。'+same+'。忽略其他商品或门店 '+m.others+' 行。';
  }
  function valid(){
    if(!ref||!data)return false;
    try{
      const x=recheckPeriod(ref,a.date.value);
      b.date.min=x.start;
      if(x.start>yesterday())throw Error('尚未到复查日，最早可核实 '+ref.first+' 的结算销量。');
      if(!b.date.value||b.date.value>yesterday()||b.date.value<x.start)
        throw Error('截止日应从复查起日至本机昨天。请核实实际结算日期。');
      if(x.start>data.end)throw Error('该商品最后一行早于复查起日，请选择较新的日报。');
      coverage.textContent=receipt();issue();return true;
    }catch(e){coverage.textContent='';issue(e.message);return false}
  }
  function change(){
    revoke();run.disabled=true;confirm.checked=false;confirm.disabled=!valid();
  }
  function commit(){
    if(!confirm.checked||!valid()){change();return}
    revoke();
    try{
      const review=reviewSales(ref,data.counts,a.date.value,b.date.value,today());
      answer={review,receipt:receipt(),label:label()};
      psSummary(ref,review,result);
    }catch(e){issue(e.message)}
  }
  function print(){
    if(!answer||!ref||result.hidden)return;
    endPrint();
    const paper=psPaper(ref,answer.review,answer.label,answer.receipt);
    document.body.append(paper);document.body.classList.add('ps-printing');
  }
  window.addEventListener('beforeprint',print);
  window.addEventListener('afterprint',endPrint);
  window.addEventListener('pagehide',clear);
  clear();
  return {clear,fromTask:(load,expected)=>begin('current',load,expected)};
}
