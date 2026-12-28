export function attachRounds(template,css,api){
  const el=(name,value='',className='')=>{
    const node=document.createElement(name);node.textContent=value;
    if(className)node.className=className;
    return node;
  };
  const button=(label,fn,style='')=>{
    const item=el('button',label,style);item.type='button';item.onclick=fn;return item;
  };
  // Only fixed bundled markup enters the HTML parser. CSV and HTTP content
  // goes through textContent. The CSS is locally scoped to the dialog.
  const doc=new DOMParser().parseFromString(template,'text/html');
  const dialog=document.importNode(doc.querySelector('dialog'),true);
  document.head.append(el('style',css));document.body.append(dialog);
  const $=id=>dialog.querySelector('#round-'+id);
  const scroll=dialog.querySelector('.rk-scroll');
  const files=roundFiles({...api,reviewWeek});
  const reader=createRoundReader($('saved'),files,api);
  let exporting=0,lastExport=0;
  const metric={stock_on_hand:'库存',paid_orders:'支付订单',visitors:'访客',units_sold:'销量',price:'价格',promotion_active:'促销'};
  const names=arr=>arr.map(x=>metric[x]).join('、');
  const number=v=>v.toLocaleString('zh-CN');
  const sourceFile=document.querySelector('#csv-file');
  const note=el('aside');note.id='round-note';note.hidden=true;
  const result=document.querySelector('#result-overview');
  result.querySelector('.scope-bar').after(note);
  let stage='intro',generation=0,working,queue,practice=false,source=null,method='volume',page=0;
  const selected=new Set();
  const pageSize=8;
  const gaps=showRoundGaps($,el,api.csv);
  const plan=connectRoundPlan($,el,number,selected,renderList,locateCandidate);
  let opening=false,lastDone=-1;
  const opener=button('多商品巡检',()=>{
    if(dialog.open)return;
    $('current').hidden=!sourceFile.files?.length;
    dialog.showModal();$('title').focus({preventScroll:true});
  });
  opener.id='round-open';opener.setAttribute('aria-haspopup','dialog');opener.setAttribute('aria-controls',dialog.id);
  document.querySelector('.work-links').prepend(opener);
  const loadExisting=button('选多件一起查',()=>{
    opener.click();
    if(stage==='intro'&&sourceFile.files?.length)void ingest(sourceFile.files[0]);
  });
  loadExisting.id='round-shortcut';document.querySelector('#csv-priority').before(loadExisting);
  $('close').onclick=$('return').onclick=()=>dialog.close();
  function show(value,heading){
    stage=value;
    for(const [part,sections] of Object.entries({intro:['intro'],saved:['saved','restore-footer'],work:['work','selecting'],
        review:['review','confirm'],outcome:['outcome','continuing']})){
      for(const name of sections)$(name).hidden=part!==value;
    }
    $('stage').textContent={intro:'选择日报',saved:'查看存档',work:'勾选商品',review:'数据预检',outcome:'巡检结果'}[stage];
    $('error').hidden=true;$('error').textContent='';
    scroll.scrollTop=0;
    if(dialog.open&&heading)$(heading).focus({preventScroll:true});
  }
  function problem(message){
    $('error').textContent=message;$('error').hidden=false;scroll.scrollTop=0;
    if(dialog.open)$('error').focus({preventScroll:true});
  }
  function clear(){
    note.hidden=true;note.replaceChildren();
    plan.reset();gaps.clear();reader.clear();resetExport();$('save-box').hidden=true;$('save-info').textContent='';
    generation++;working=queue=source=null;selected.clear();lastDone=-1;
    practice=false;method='volume';page=0;
    for(const name of ['file','source','declared','updated','fetched','search'])$(name).value='';
    $('partial').checked=$('allow').checked=$('excluded').open=false;
    $('pick-note').textContent='';$('pick-note').hidden=true;
    for(const box of ['summary','declaration','list','picked','page','verifying','review-period','where','telemetry','reviewed','tasks','progress'])$(box).replaceChildren();
    $('excluded').querySelector('div').replaceChildren();
    $('partial-label').querySelector('span').textContent='';
    if($('download').hasAttribute('href'))URL.revokeObjectURL($('download').href);
    $('download').removeAttribute('href');
    $('current').hidden=!sourceFile.files?.length;
    opener.textContent='多商品巡检';loadExisting.textContent='选多件一起查';
    show('intro','title');
  }
  $('empty-back').onclick=$('replace').onclick=$('restore-back').onclick=clear;
  $('restore').onclick=()=>{
    if(stage!=='intro')return;
    clear();show('saved');reader.focus();
  };
  $('new').onclick=()=>{
    const s=queue?.view();
    if(!s||s.active||s.queued||opening)return;
    clear();
  };
  function period(scan){
    const w=scan.windows;
    if(!w)return '没有可对齐的日期，请核对原始日报。';
    const span=v=>v.start+' 至 '+v.end;
    return '对照 '+span(w.baselineWindow)+'\n观察 '+span(w.anomalyWindow);
  }
  function describe(s){
    plan.reset(s);gaps.show(working.text,s);
    const empty=!s.candidates.length;
    for(const el of [$('source-box'),$('explain'),$('search').parentElement,dialog.querySelector('.rk-head'),$('preflight')])
      el.hidden=empty;
    $('empty-back').hidden=!empty;
    const count=s.comparable?s.candidates.length+' 款降幅达到 10%':'无法判断降幅';
    $('summary').replaceChildren(el('h3',s.storeId),
      el('p',period(s),'rk-period'),el('p','共 '+s.total+' 款　'+s.comparable+' 款可比　'+count,'rk-counts'));
    const skip=s.excluded;
    const line=[['缺报或不足两周',skip.gaps],['没有更新至末日',skip.earlier],['对照期零成交',skip.zero],
      ['格式或数值异常',skip.invalid],['未达到降幅门槛',s.comparable-s.candidates.length]]
      .filter(([,n])=>n).map(([k,n])=>k+' '+n+' 款');
    $('excluded').querySelector('div').textContent=(line.length?line.join('，')+'。':'全部商品都已列出。')+
      '使用全店最近的同一段 14 天，较早的记录不会提交。缺报保留为未知。要核对其他时段，请单独导入。';
    $('declaration').textContent=practice?'合成练习 · 来源更新 '+source.updated.replace('T',' ')+'，导出 '+
      source.fetched.replace('T',' ')+'（本地时间）':'统一填写这批商品的来源与本地时间。仅预检勾选的商品。';
    $('inputs').hidden=practice;$('partial-label').hidden=!s.missing.length;
    if(s.missing.length)$('partial-label').querySelector('span').textContent='允许缺列，按缺报处理'+names(s.missing);
    $('download').hidden=!practice;
    if(practice)$('download').href=URL.createObjectURL(new Blob([working.text],{type:'text/csv;charset=utf-8'}));
  }
  async function ingest(file){
    clear();
    const mark=generation;
    $('pick-note').hidden=false;$('pick-note').textContent='正在本地筛选…';
    try{
      if(file&&file.size>1024*1024)throw Error('文件超过 1 MiB。请按门店拆分。');
      const sample=file?null:practiceRound();
      const text=file?await api.fileText(file):sample.text;
      if(mark!==generation)return;
      working={text,scan:scanStore(text,api.csv)};
      practice=!!sample;source=sample?.source;
      describe(working.scan);renderList();show('work','summary');
    }catch(error){
      if(mark!==generation)return;
      clear();problem(error.message||'未能读取文件，请更换一份日报。');
    }
  }
  $('file').onchange=()=>{if($('file').files?.[0])void ingest($('file').files[0])};
  $('pick').onclick=()=>$('file').click();
  $('current').onclick=()=>sourceFile.files?.[0]?void ingest(sourceFile.files[0]):problem('请先选择日报。');
  $('practice').onclick=()=>void ingest(null);

  function refreshSelection(manual=false){
    plan.status(manual);
    const ids=[...selected];
    const {n,selected:loss,best,missed}=chosenTotals(working.scan,ids);
    const picked=$('picked');
    if(!working.scan.candidates.length){
      const {total,comparable}=working.scan;
      picked.replaceChildren(el('strong',comparable?'可比商品均无需启动巡检':'请先核对报表'));
      if(total>comparable)picked.append(el('span',(total-comparable)+' 款不可比，销量变化尚不能判断。','rk-fine'));
      $('preflight').disabled=true;return;
    }
    picked.replaceChildren(el('strong',n?'已选 '+n+' 款商品 · 共少售 '+number(loss)+' 件':'勾选要核对的商品，最多 5 款'));
    if(n){
      picked.append(el('span',ids.join('、'),'rk-selected'));
      picked.append(el('span',missed?'同样选 '+n+' 款，按少售优先可覆盖 '+number(best)+' 件，相差 '+number(missed)+' 件。':
        '与相同名额按少售优先的总缺口相同。','rk-fine'));
    }else picked.append(el('span','只向本机提交你勾选的商品。','rk-fine'));
    for(const box of $('list').querySelectorAll('input[type=checkbox]')){
      box.disabled=!box.checked&&n>=5;
      box.closest('li').classList.toggle('rk-selected-row',box.checked);
    }
    $('preflight').disabled=n===0;$('preflight').textContent=n?'预检 '+n+' 项':'预检所选商品';
  }
  function orderRows(){
    return method==='volume'?working.scan.candidates:[...working.scan.candidates].sort(compareRound);
  }
  function locateCandidate(id){
    const i=orderRows().findIndex(r=>r.skuId===id);
    if(i<0)return;
    $('search').value='';page=Math.floor(i/pageSize);renderList();
    const details=$('list').children[i%pageSize].querySelector('details');
    details.open=true;
    details.append(button('返回组合比较',()=>{
      const summary=$('plan').querySelector('summary');
      summary.focus();summary.scrollIntoView({block:'start'});
    },'rk-text'));
    details.querySelector('summary').focus();details.scrollIntoView({block:'center'});
  }
  function renderList(){
    const s=working.scan;
    const list=$('list'),q=$('search').value.trim().toLowerCase(),size=pageSize;
    const raw=method==='volume';
    const order=orderRows();
    const rows=order.filter(r=>r.skuId.toLowerCase().includes(q));
    const pages=Math.ceil(rows.length/size);
    page=Math.max(0,Math.min(pages-1,page));
    $('volume').setAttribute('aria-pressed',String(raw));$('stable').setAttribute('aria-pressed',String(!raw));
    $('explain').textContent=raw?'按两周少售件数从多到少排列。点「单日影响」可查看哪天最影响比较。':
      '辅助顺序。逐个去掉同星期的两天，仍达门槛次数多的靠前。次数相同时，优先看剩余缺口较大的商品。刚发生的下降可能排后。';
    list.replaceChildren();
    if(!rows.length)list.append(el('li',q?'没有匹配的商品，请调整搜索词。':s.comparable?
      '本期可比商品没有达到 10% 的下降门槛。':'当前没有可比商品。请查看上方说明，核对后重新选择报表。','rk-empty'));
    for(const row of rows.slice(page*size,(page+1)*size)){
      const li=el('li'),label=el('label'),box=el('input');
      box.type='checkbox';box.checked=selected.has(row.skuId);
      label.append(box,el('strong',row.skuId));
      box.onchange=()=>{
        if(box.checked&&selected.size<5)selected.add(row.skuId);
        else{box.checked=false;selected.delete(row.skuId)}
        refreshSelection(true);
      };
      const pair=el('span',number(row.before)+' → '+number(row.after)+' 件','rk-pair');
      const loss=el('div','','rk-loss');
      const bar=el('i');
      bar.style.setProperty('--portion',String(row.delta/s.candidates[0].delta));
      loss.append(el('strong','少售 '+number(row.delta)+' 件'),bar);
      const details=el('details'),summary=el('summary','单日影响 · '+row.support+'/7');
      summary.setAttribute('aria-label',row.skuId+' 单日影响，去掉一天后 '+row.support+' 次仍达到门槛');
      const d=row.influence;
      details.append(summary,el('p','依次去掉同星期两天，仍达到降幅门槛 '+row.support+' 次。影响最大的一对是 '+
        d.before+' 和 '+d.after+'。去掉这一对，'+(row.minimum>=0?'还少售 '+number(row.minimum):'转为多售 '+number(-row.minimum))+' 件。'));
      li.append(label,pair,loss,details);list.append(li);
    }
    $('page').textContent='第 '+(page+1)+' / '+pages+' 页';
    $('prev').disabled=!page;$('next').disabled=page+1>=pages;
    $('page').parentElement.hidden=pages<=1;
    refreshSelection();
  }
  for(const key of ['volume','stable'])$(key).onclick=()=>{method=key;page=0;renderList()};
  $('search').oninput=()=>{page=0;renderList()};
  for(const [key,step] of [['prev',-1],['next',1]])$(key).onclick=()=>{
    page+=step;renderList();$('search').focus();$('search').scrollIntoView({block:'center'});
  };
  const inputs=()=>practice?source:{
    ...Object.fromEntries(['source','declared','updated','fetched'].map(k=>[k,$(k).value])),partial:$('partial').checked};
  function scopeLabel(){
    const meta=inputs();
    return [el('strong',working.scan.storeId),el('p',period(working.scan),'rk-period'),el('p',meta.source+' · '+
      (meta.declared==='true'?'合成数据':meta.declared==='false'?'自述真实数据，未经验证':'来源性质未声明'))];
  }
  $('preflight').onclick=async()=>{
    if(stage!=='work'||!working||!selected.size)return;
    $('back').disabled=true;$('launch').hidden=true;$('allow').checked=false;$('accept').hidden=true;
    $('reviewed').replaceChildren();
    $('review-period').replaceChildren(...scopeLabel());
    $('verifying').textContent='正在预检…';
    show('review','review-title');
    try{
      const result=await prepareRound({...working,source:inputs(),selected:[...selected],method},api,
        (n,total)=>{$('verifying').textContent='预检 '+n+' / '+total});
      queue=createRoundQueue(result,api,renderTasks);
      const view=queue.view(),gaps=view.rows.some(r=>r.gaps?.length>0);
      for(const r of view.rows){
        const li=el('li');
        li.append(el('strong',r.skuId),el('span',r.reason??(r.gaps.length?'有缺报 · '+names(r.gaps):'预检通过 · 14 天'),
          r.reason||r.gaps?.length?'rk-warning':'rk-ok'));
        $('reviewed').append(li);
      }
      $('verifying').textContent=view.ready+' 项可启动'+(view.blocked?'，'+view.blocked+' 项停在预检。可返回改选或只启动通过的商品。':'');
      $('accept').hidden=!gaps;
      $('launch').hidden=false;$('launch').disabled=gaps||!view.ready;
      $('launch').textContent=view.blocked?'仅启动通过的 '+view.ready+' 项':'启动 '+view.ready+' 项诊断';
    }catch(error){
      show('work');problem(error.message||'未能预检选中的商品。');
    }finally{$('back').disabled=false}
  };
  $('allow').onchange=()=>{$('launch').disabled=!$('allow').checked};
  $('back').onclick=()=>{if(stage==='review'){queue=null;show('work','summary')}};
  $('launch').onclick=()=>{
    if(!queue||stage!=='review'||$('launch').disabled)return;
    $('launch').disabled=true;
    $('where').replaceChildren(...scopeLabel());
    queue.start($('allow').checked);
    show('outcome','progress');
  };

  const statuses={blocked:'预检停止',queued:'待提交',sending:'正在提交',following:'正在核对',
    unconfirmed:'任务待核对',unknown:'提交待确认',failed:'执行失败',cancelled:'已取消',
    completed:'已完成',refused:'未受理',busy:'暂未提交'};
  const steps={unknown:'核对回执',unconfirmed:'核对原任务',refused:'单独再试',busy:'再次核对'};
  function pairAdvice(row){
    const c=row.pairs.changes;
    if(!c.length)return '逐个去掉同星期的一对日期，七次仍达到下降门槛。';
    const example=c[0];
    const remaining=!example.base?'对照为零，无法比较':example.delta===0?'两期持平':
      example.delta<0?'反而多售 '+number(-example.delta)+' 件':'仍少售 '+number(example.delta)+' 件，降幅已不足 10%';
    return '有 '+c.length+' 对日期会改变判断。去掉 '+example.before+' 与 '+example.after+' 后，'+remaining+'。请先核对这两天的原始订单。';
  }
  function sameScreen(row){
    const content=id=>document.getElementById(id).textContent;
    const url=document.getElementById('result-download').getAttribute('href');
    const w=working?.scan.windows;
    const dates=window=>window.start+' 至 '+(window.start.slice(0,4)===window.end.slice(0,4)?window.end.slice(5):window.end);
    return !result.hidden&&w&&row.phase==='completed'&&content('run-identity-id')===row.id&&
      content('run-identity-version')===row.version&&content('scope-store')===row.storeId&&
      content('scope-sku')===row.skuId&&result.dataset.outcome===row.outcome&&
      content('scope-baseline').replaceAll('/','-')===dates(w.baselineWindow)&&
      content('scope-anomaly').replaceAll('/','-')===dates(w.anomalyWindow)&&
      url&&URL.canParse(url,location.href)&&new URL(url,location.href).href===location.origin+'/api/runs/'+row.id+'/report';
  }
  function linkReport(){
    const state=queue?.view();
    const row=state?.started&&state.rows.find(sameScreen);
    if(!row){
      note.hidden=true;note.replaceChildren();delete note.dataset.task;return;
    }
    if(!note.hidden&&note.dataset.task===row.id)return;
    note.dataset.task=row.id;
    const again=button('返回本批',()=>{
      if(!sameScreen(row)||dialog.open)return;
      opener.focus({preventScroll:true});opener.click();
      const last=[...$('tasks').querySelectorAll('[data-open]')].find(btn=>btn.dataset.open===row.id);
      if(last){last.focus({preventScroll:true});last.scrollIntoView({behavior:'instant',block:'center'})}
    });
    again.id='round-again';
    note.dataset.caution=String(row.pairs.changes.length>0);
    note.replaceChildren(el('p','本批巡检 · '+pairAdvice(row)),again);note.hidden=false;
  }
  const watch=new MutationObserver(linkReport);
  for(const id of ['run-identity-id','run-identity-version','scope-store','scope-sku','scope-baseline','scope-anomaly'])
    watch.observe(document.getElementById(id),{subtree:true,childList:true,characterData:true});
  watch.observe(result,{attributes:true,attributeFilter:['hidden','data-outcome']});
  watch.observe(document.getElementById('result-download'),{attributes:true,attributeFilter:['href']});
  let focusing;
  function focusReport(row){
    focusing?.abort();
    const control=new AbortController();
    focusing=control;
    const stop=()=>control.abort();
    const timer=setTimeout(stop,7000);
    const follow=new MutationObserver(face);
    const opts={capture:true,passive:true,signal:control.signal};
    for(const ev of ['keydown','pointerdown','wheel','touchstart','input','visibilitychange'])
      document.addEventListener(ev,stop,opts);
    control.signal.addEventListener('abort',()=>{clearTimeout(timer);follow.disconnect()},{once:true});
    function face(){
      if(result.hidden)return;
      if(!sameScreen(row)){stop();return}
      follow.disconnect();
      requestAnimationFrame(()=>{
        if(!control.signal.aborted&&!document.hidden&&!dialog.open&&sameScreen(row)&&location.hash==='#workbench'){
          result.focus({preventScroll:true});result.scrollIntoView({behavior:'instant',block:'start'});
        }
        stop();
      });
    }
    follow.observe(result,{attributes:true,attributeFilter:['hidden']});face();
  }
  function resetExport(){
    exporting++;lastExport=0;$('save').disabled=false;$('save-status').textContent='';
  }
  function updateExport(done){
    if(lastExport&&done>lastExport){
      $('save-status').textContent='上次下载含 '+lastExport+' 份。新增 '+(done-lastExport)+' 份，建议重新保存本批。';
      $('save').disabled=false;
    }
  }
  $('save').onclick=async()=>{
    if(!queue||stage!=='outcome'||!dialog.open||$('save').disabled)return;
    const snapshot=queue.snapshot();
    if(!snapshot)return;
    const mark=++exporting;lastExport=0;
    const valid=()=>mark===exporting&&dialog.open&&stage==='outcome';
    $('save').disabled=true;$('save-status').textContent='正在核对已完成的报告…';
    try{
      const {text,checksum}=await files.encode(snapshot);
      if(!valid())return;
      const link=el('a'),url=URL.createObjectURL(new Blob([text],{type:'application/json'}));
      link.href=url;link.download='store-round-'+checksum.slice(0,12)+'.json';
      try{link.click()}finally{setTimeout(()=>URL.revokeObjectURL(url),1000)}
      $('save-status').textContent='已请求下载 '+snapshot.rows.length+' 份报告。请确认文件已保存在本机。';
      lastExport=snapshot.rows.length;updateExport(queue.view().done);
      // Prevent the second event in a double click from exporting twice.
      setTimeout(()=>{if(valid())$('save').disabled=false},550);
    }catch{
      if(!valid())return;
      $('save').disabled=false;
      $('save-status').textContent='未能生成档案。请先分别下载报告，再核对本批数据。';
    }
  };
  function renderTasks(state){
    updateExport(state.done);
    $('save-box').hidden=state.done===0;
    const skipped=state.rows.length-state.done;
    $('save-info').textContent=skipped?'只保存已完成的报告，'+skipped+' 款未包含':'可保存本批全部已完成报告';
    $('save').textContent='保存本批 '+state.done+' 份';
    const n=state.rows.length-state.blocked;
    const left=state.queued;
    const finished=state.done+state.failed;
    const label='已完成 '+state.done+' / '+n;
    const counts=[['待提交',left],['处理中',state.active],['待核对',state.unknown],['未受理',state.refused],
      ['失败或取消',state.failed],['预检停止',state.blocked]].filter(([,v])=>v>0);
    $('progress').textContent=[label,...state.paused?['暂停待发项']:[],...counts.map(([k,v])=>k+' '+v)].join(' · ');
    opener.textContent='多商品巡检 '+state.done+'/'+n;loadExisting.textContent='查看本批巡检';
    $('fill').style.width=(100*finished/n)+'%';
    $('telemetry').replaceChildren(el('span','同版复用 '+state.shared+' 项'),el('span','回执核对 '+state.recovered+' 项'),
      el('span','已完成报告共读取 '+state.reads+' 次（含复用前的读取）'));
    const pause=$('pause');
    pause.hidden=!state.paused&&!left;
    pause.textContent=state.paused?'继续提交 '+left+' 项':'暂停待发项';
    $('new').disabled=Boolean(state.active||left||opening);
    // Preserve focus on another task while one job is finishing.
    const list=$('tasks');
    for(const [i,row] of state.rows.entries()){
      let item=list.children[i];
      if(!item){item=el('li');list.append(item)}
      const retry=Object.hasOwn(steps,row.phase);
      if(item.dataset.state===row.phase){
        const again=item.querySelector('[data-retry]');
        if(again)again.disabled=state.active>=2||state.paused;
        continue;
      }
      const focused=item.contains(document.activeElement);
      item.replaceChildren();item.dataset.state=row.phase;
      const header=el('div','','rk-task-line');
      header.append(el('strong',row.skuId),el('span',statuses[row.phase],
        row.phase==='completed'?'rk-ok':retry||['blocked','cancelled','failed'].includes(row.phase)?'rk-warning':''));
      item.append(header);
      if(row.reason)item.append(el('p',row.reason));
      if(row.phase==='completed'){
        item.dataset.run=row.id;
        item.append(el('p',number(row.before)+' → '+number(row.after)+' 件，少售 '+number(row.delta)+' 件。'));
        if(row.pairs.changes.length)item.append(el('p',pairAdvice(row),'rk-caution'));
        const info=[api.outcomeLabels[row.outcome],row.reads+' 次读取'];
        if(row.reuse)info.push(row.reuse==='active'?'加入同版任务':'复用已有报告');
        if(row.recovered)info.push('已查回原回执');
        item.append(el('p',info.join(' · '),'rk-result'),el('p',row.recommendation));
        const links=el('div','','rk-links');
        const open=button('查看诊断',()=>void locate(row),'rk-text');
        open.dataset.open=row.id;
        const a=el('a','下载报告 JSON');
        a.href='/api/runs/'+row.id+'/report';a.download=row.id+'.json';
        const ledger=el('a','登记跟进');ledger.href='/followup#run/'+row.id;ledger.target='_blank';ledger.rel='noopener';
        links.append(open,a,ledger);item.append(links);
      }
      if(retry){
        const control=button(steps[row.phase],()=>{
          if(queue?.retry(i))$('progress').focus({preventScroll:true});
        });
        control.dataset.retry=i;control.disabled=state.active>=2||state.paused;item.append(control);
      }
      if(row.request)item.append(el('small','最近请求 '+row.request+(row.id?'　任务 '+row.id.slice(4,12):'')));
      if(focused&&dialog.open)$('progress').focus({preventScroll:true});
    }
    linkReport();
    if(!state.active&&!left&&state.done!==lastDone){
      lastDone=state.done;
      document.querySelector('#history-refresh').click();
    }
  }
  $('pause').onclick=()=>{
    if(!queue)return;
    if(queue.view().paused)queue.resume();else queue.pause();
    if(dialog.open&&$('pause').hidden)$('progress').focus({preventScroll:true});
  };
  async function locate(row){
    if(opening||!dialog.open||!queue||stage!=='outcome')return;
    const mark=generation,owner=queue;
    opening=true;$('new').disabled=true;$('error').hidden=true;
    const current=()=>dialog.open&&mark===generation&&owner===queue;
    try{
      const run=await api.request('/api/runs/'+row.id,{},6000);
      if(!current())return;
      if(!owner.matches(row.id,run))throw Error();
      const id=key=>document.getElementById(key);
      id('history-query').value='';id('history-filter').value='';
      const list=id('run-history');
      const target=()=>[...list.querySelectorAll('[data-run-id]')].find(x=>x.dataset.runId===row.id);
      // Only trust a button rendered after the requested history refresh.
      const prior=target();id('history-refresh').click();
      for(let n=0;n<80;n++){
        if(!current())return;
        const match=target();
        if(match&&match!==prior){
          dialog.close();match.click();focusReport(row);return;
        }
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      throw Error();
    }catch{
      if(current())problem('这份结果暂时无法重新核对。请刷新近期任务，或查看已保存的报告。');
    }finally{
      opening=false;
      if(owner===queue)$('new').disabled=!!(owner.view().active||owner.view().queued);
    }
  }
  // Closing a saved archive discards that file only. Running batches survive it.
  function closed(){
    resetExport();
    generation++;
    if(stage==='intro'||stage==='saved')clear();
  }
  if('onbeforetoggle' in dialog){
    dialog.addEventListener('beforetoggle',e=>{if(e.newState==='closed')closed()});
  }else dialog.addEventListener('close',()=>{if(!dialog.open)closed()});
  clear();
}
