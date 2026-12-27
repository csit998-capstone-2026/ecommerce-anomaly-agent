function launchLocal({samples,plot,review},sourceText){
  const view=key=>byId(key);
  drawSales(view('example-chart'),plot,'2025-05-28');
  const capable=typeof Worker==='function'&&typeof crypto?.randomUUID==='function'&&crypto.subtle&&
    typeof Array.prototype.toSorted==='function'&&typeof structuredClone==='function'&&
    typeof URL.createObjectURL==='function'&&typeof HTMLDialogElement==='function';
  if(!capable){
    show('unsupported',true);
    for(const btn of document.querySelectorAll('#home button'))btn.disabled=true;
    return;
  }
  let current=null,serial=0,report=null,ready='',topic,proofRows=[],proofIndex=0,matchTurn=0,proofTurn=0;
  const urls=new Set();
  const hideError=()=>{write('error','');show('error',false)};
  const focus=id=>view(id).focus({preventScroll:true});
  const move=id=>{focus(id);view(id).scrollIntoView({block:'start'})};
  const message=err=>{
    const word=err?.message||'操作未完成，请重试。';
    write('error',word);show('error',true);move('error');
  };
  const busy=(active,title)=>{
    show('busy',active);
    if(active){write('progress-title',title);write('progress','本页单独计算，随时可以取消。');move('progress-title')}
  };
  function release(key){
    if(urls.delete(key))URL.revokeObjectURL(key);
  }
  function download(name,content,type='application/json'){
    const key=URL.createObjectURL(new Blob([content],{type}));
    urls.add(key);
    const a=el('a');a.href=key;a.download=name;a.hidden=true;
    document.body.append(a);a.click();a.remove();
    setTimeout(()=>release(key),1500);
  }
  function channel(observer,paired=false){
    const common=sourceText.slice(0,review.boundary);
    const chunks=observer?.walk?
      [common.slice(0,review.walk.cut),review.walk.expose,review.walk.controller]:
      observer?.scope?
      [common.slice(0,review.scope.cut),review.scope.expose,review.extension.slice(0,review.common),review.scope.controller]:
      paired||observer?.pair||observer?.daily?
      [common,review.extension.slice(0,review.common),observer?.daily?review.daily:review.pair]:
      observer?[common,observer.meter?review.meter:review.extension]:[sourceText];
    const url=URL.createObjectURL(new Blob(chunks,{type:'text/javascript'}));
    let worker;
    try{worker=new Worker(url)}finally{URL.revokeObjectURL(url)}
    const pending=new Map();
    const end=()=>{
      worker.terminate();
      for(const {reject,timer} of pending.values()){
        clearTimeout(timer);reject(Error('本次操作已取消。'));
      }
      pending.clear();
    };
    const fail=()=>{
      if(current!==api){if(observer?.alive(api))observer.fail();return}
      reset(false);message(Error('本机计算中断。请用最新浏览器重新打开文件，或缩短日期范围。'));
    };
    const api={end,send(action){
      return new Promise((resolve,reject)=>{
        const seq=++serial,timer=setTimeout(fail,45000);
        pending.set(seq,{resolve,reject,timer});
        try{worker.postMessage({seq,action})}
        catch{clearTimeout(timer);pending.delete(seq);reject(Error('文件不可读，请重新选择。'))}
      });
    }};
    worker.addEventListener('message',({data})=>{
      if(api!==current&&!observer?.alive(api))return;
      if(data.progress){
        if(api!==current){observer.progress(data.progress);return}
        const x=data.progress;
        const phase={tool_decision:'核对查询范围',tool_result:'已读取',schedule:'安排任务',repair:'局部重查',
          rank:'比较经营线索',verify:'核对支持与反对证据',context:'选择问答证据',stop:'复算诊断结果'};
        write('progress','第 '+x.step+' 步　'+phase[x.kind]+(x.metric?' · '+names[x.metric]:''));
        return;
      }
      const q=pending.get(data.seq);if(!q)return;
      pending.delete(data.seq);clearTimeout(q.timer);
      if(data.error)q.reject(Error(data.error));else q.resolve(data.data);
    });
    worker.addEventListener('error',e=>{e.preventDefault();fail()});
    worker.addEventListener('messageerror',fail);
    return api;
  }
  function reset(reveal=true){
    walk.close();changes.clear();meter.clear();pairs.clear();
    const prior=current;current=null;prior?.end();
    for(const key of [...urls])release(key);
    report=null;topic=undefined;ready='';matchTurn++;proofTurn++;proofRows=[];proofIndex=0;
    if(view('proof').open)view('proof').close();
    for(const id of ['sheet','confirm','busy','report','clear','topic-row','sheet-fields','match'])show(id,false);
    for(const id of ['confirmation','product','answers','quick','verdict','summary','trend','facts',
      'rank-content','ops-content','metric-content','rows'])view(id).replaceChildren();
    for(const id of ['focus-day','report-title','origin','identity','topic','proof-text','proof-scope','page','range',
      'edition','group-count','progress','nature-tag','chat-status','binding'])write(id,'');
    for(const id of ['report','identity','binding'])for(const key of Object.keys(view(id).dataset))delete view(id).dataset[key];
    for(const item of document.querySelectorAll('details'))item.open=false;
    for(const id of ['sheet-fields','ask'])view(id).reset();
    for(const id of ['input-file','saved-file','match-file','pair-file','store','sku','question'])view(id).value='';
    for(const id of ['product','run','preview-csv','send','compare','end-topic'])view(id).disabled=false;
    show('home',true);hideError();
    if(reveal){focus('hero-heading');window.scrollTo(0,0)}
  }
  const options=()=>{
    const text=id=>view(id).value;
    const kind=text('nature');
    return {storeId:text('store'),skuId:text('sku'),updated:text('updated'),fetched:text('fetched'),sourceName:text('source'),
      synthetic:kind==='unverified'?undefined:kind==='synthetic',
      baselineWindow:{start:text('before-start'),end:text('before-end')},
      anomalyWindow:{start:text('after-start'),end:text('after-end')}};
  };
  function approve(v,iso){
    ready=v.inputVersion;previewPanel(v,iso);show('confirm',true);
    view('run').disabled=false;move('confirm-heading');
  }
  let sheetTurn=0;
  function edited(){
    ++sheetTurn;ready='';show('confirm',false);
    view('confirmation').replaceChildren();hideError();
  }
  async function choose(){
    const work=current;
    edited();const turn=sheetTurn;
    show('sheet-fields',false);
    const pick=view('product');if(pick.value==='')return;
    pick.disabled=true;
    try{
      const info=await work.send({type:'choose',index:Number(pick.value)});
      if(work!==current||sheetTurn!==turn)return;
      view('sheet-fields').reset();
      for(const [id,k] of [['store','storeId'],['sku','skuId']]){
        view(id).readOnly=!!info[k];view(id).value=info[k]||'';
      }
      const dates=info.suggestion;
      for(const [section,k] of [['before','baselineWindow'],['after','anomalyWindow']]){
        for(const side of ['start','end'])view(section+'-'+side).value=dates?.[k]?.[side]||'';
      }
      write('range',info.start+' 至 '+info.end+' 共 '+info.days+' 个记录日。'+(dates?'已选最近连续 14 天，可改日期。':
        '没有连续 14 天可供预选，请手动指定日期。')+(info.gaps?'有 '+info.gaps+' 天未列在日报中。':'')+
        (info.missingMetrics.length?'未提供'+info.missingMetrics.map(k=>names[k]).join('、')+'。':''));
      write('timezone','按本机时区 '+Intl.DateTimeFormat().resolvedOptions().timeZone+' 填写。请使用报表上的实际时刻。');
      show('sheet-fields',true);
    }catch(e){if(current===work){pick.value='';message(e)}}
    finally{if(current===work)pick.disabled=false}
  }
  function sheet(v){
    show('sheet',true);write('group-count',v.scopes.length+' 组商品');
    const pick=view('product');
    if(v.scopes.length>1)pick.add(new Option('请选择一家店和一款商品',''));
    v.scopes.forEach((s,i)=>pick.add(new Option((s.skuId||'待填 SKU')+' / '+(s.storeId||'待填门店')+' · '+s.rows+' 行',String(i))));
    show('choose-product',v.scopes.length>1);
    move('sheet-heading');
    if(v.scopes.length===1)void choose();
  }
  function present(r){
    report=r;paintReport(r,showProof);changes.present(r);
    suggestions(['主要证据有哪些？','有没有反对证据？','还缺哪些数据？',r.delta?'补查后结论有什么变化？':'单日会改变判断吗？']);
    view('report').hidden=false;busy(false);focus('report-title');window.scrollTo(0,0);
  }
  async function execute(work,version){
    if(!work||work!==current||!version)return;
    ready='';show('sheet',false);show('confirm',false);hideError();
    view('run').disabled=true;busy(true,'正在诊断');
    try{
      const r=await work.send({type:'start',inputVersion:version});
      if(work===current)present(r);
    }catch(e){if(work===current){reset(false);message(e)}}
  }
  async function open(file,type,example=false){
    reset(false);show('home',false);show('clear',true);
    busy(true,type==='open'?'正在复算存档':type==='pair'?'正在核对相邻两版':'正在核对资料');
    let work=null;
    try{
      work=channel(null,type==='pair');current=work;
      const out=await work.send({type,file});
      if(current!==work)return;
      if(example)return execute(work,out.inputVersion);
      busy(false);
      if(type==='pair')present(out);
      else if(type==='open'){changes.archive(file);present(out)}
      else if(type==='csv')sheet(out);
      else approve(out);
    }catch(e){if(current===work){reset(false);message(e)}}
  }
  function picker(id,take){
    view(id).addEventListener('change',()=>{
      const f=view(id).files?.[0];view(id).value='';
      if(f)void take(f);
    });
  }
  on('example-stock',()=>open(new Blob([readExample(review.stock.input)]),'input',true));
  on('example-gap',()=>open(new Blob([readExample(review.gap)]),'input',true));
  on('open-input',()=>view('input-file').click());
  on('open-saved',()=>view('saved-file').click());
  on('open-pair',()=>view('pair-file').click());
  picker('pair-file',f=>open(f,'pair'));
  picker('input-file',f=>open(f,/\.csv$/i.test(f.name)?'csv':'input'));
  picker('saved-file',f=>open(f,'open'));
  for(const id of ['02','04'])on('example'+Number(id),()=>open(new Blob([readExample(samples[id])]),'input',true));
  for(const id of ['clear','cancel'])on(id,()=>reset());
  window.addEventListener('pagehide',()=>reset(false));
  on('template',()=>download('商品日报模板.csv','\uFEFF门店 ID,商品 SKU,日期,成交件数,访客数,支付订单数,可售库存,商品价格,促销标记\r\n','text/csv;charset=utf-8'));
  view('product').addEventListener('change',choose);
  view('sheet-fields').addEventListener('input',edited);
  view('sheet-fields').addEventListener('submit',async e=>{
    e.preventDefault();if(!current||view('preview-csv').disabled)return;
    edited();
    const work=current,turn=sheetTurn;view('preview-csv').disabled=true;view('product').disabled=true;
    try{
      const settings=options();
      const out=await work.send({type:'preview',index:Number(view('product').value),options:settings});
      if(current===work&&turn===sheetTurn)approve(out,{
        updated:new Date(settings.updated).toISOString(),fetched:new Date(settings.fetched).toISOString()
      });
    }catch(error){if(current===work&&turn===sheetTurn)message(error)}
    finally{if(current===work){view('preview-csv').disabled=false;view('product').disabled=false}}
  });
  on('run',()=>execute(current,ready));
  const command=action=>({...action,runId:report.runId,inputVersion:report.inputVersion});
  const pairs=mountPairs({current:()=>current,selected:()=>report,channel,command,download});
  const analysis={
    current:()=>current,selected:()=>report,channel,showProof,
    async artifact(){
      if(report.phase==='archive')return changes.archiveFile();
      return new Blob([await current.send(command({type:'export',which:'report'}))]);
    }
  };
  const meter=mountMeter(analysis);
  const walk=localWalk(analysis);
  const changes=mountUpdates({
    current:()=>current,selected:()=>report,channel,command,stock:review.stock,download,
    publish(next,child){
      reset(false);current=next;
      show('home',false);show('clear',true);present(child);
    }
  });
  for(const which of ['input','report','previous-input','previous-report'])on(
    which.startsWith('previous-')?which:'download-'+which,async()=>{
    const work=current;
    if(!work||!report)return;
    try{
      const raw=await work.send(command({type:'export',which}));
      if(current===work){
        const owner=which.startsWith('previous-')?report.delta.previous:report;
        download('商流-'+(which.endsWith('input')?'原始输入':'单品报告')+'-'+owner.runId.slice(4,12)+'.json',raw);
      }
    }catch(e){if(current===work)message(e)}
  });
  on('print',()=>{if(report)window.print()});
  on('compare',()=>view('match-file').click());
  picker('match-file',async file=>{
    const work=current,turn=++matchTurn;
    if(!work||!report)return;
    changes.match(null);
    const b=view('binding');b.dataset.match='busy';b.textContent='正在核对原件…';
    try{
      await work.send(command({type:'match',file}));
      if(work===current&&turn===matchTurn){
        changes.match(file);
        b.dataset.match='yes';b.textContent='输入版本和已读取的逐日记录一致。来源未经认证。';
      }
    }catch(e){
      if(work===current&&turn===matchTurn){b.dataset.match='no';b.textContent='未匹配。'+e.message}
    }
  });
  on('to-chat',()=>move('question'));on('to-proof',()=>move('proof-heading'));
  bindQuestions(view,command,()=>current,()=>report,()=>topic,v=>{topic=v},showProof);
  async function showProof(key){
    const work=current,turn=++proofTurn;
    const x=report?.evidence.find(e=>e.id===key);
    if(!work||!x)return;
    try{
      const rows=await work.send(command({type:'evidence',key}));
      if(work!==current||turn!==proofTurn)return;
      proofRows=rows;proofIndex=0;
      write('proof-text',names[x.cause]+' · '+x.text);
      write('proof-scope','已读记录中共引用 '+rows.length+' 条。序号对应原报告中的观测顺序。');
      referencePage(rows,0);view('proof').showModal();focus('close-proof');
    }catch(e){if(work===current)message(e)}
  }
  on('prev',()=>referencePage(proofRows,--proofIndex));
  on('next',()=>referencePage(proofRows,++proofIndex));
  on('close-proof',()=>view('proof').close());
  view('proof').addEventListener('close',()=>{
    if(view('proof').open)return;
    proofRows=[];proofIndex=0;view('rows').replaceChildren();
    write('proof-text','');write('proof-scope','');
  });
}

function suggestions(labels){
  byId('quick').replaceChildren(...labels.map(word=>buttons(word,()=>{
    const box=byId('question');
    if(box.value.trim()){
      write('chat-status','输入框里还有草稿，请先发送或清空。');
    }else{box.value=word;write('chat-status','')}
    box.focus();
  },'chip')));
}
function bindQuestions(get,command,current,selected,active,setTopic,showProof){
  const input=get('question'),ask=get('ask'),box=get('answers');
  const topicView=x=>{
    setTopic(x);show('topic-row',!!x);
    write('topic',x?'当前关注 · '+names[x.subject]:'');
  };
  on('end-topic',()=>{topicView(undefined);input.focus()});
  input.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&!e.isComposing&&!e.shiftKey){
      e.preventDefault();if(!get('send').disabled)ask.requestSubmit();
    }
  });
  ask.addEventListener('submit',async e=>{
    e.preventDefault();
    const work=current(),report=selected(),text=input.value.trim();
    if(!work||!report||get('send').disabled)return;
    if(!text){write('chat-status','请先输入问题。');return}
    get('send').disabled=true;get('end-topic').disabled=true;
    write('chat-status','正在核对已读证据…');
    try{
      const answer=aboutChange(text,report)??await work.send(command({type:'question',text,topic:active()}));
      if(work!==current()||selected()!==report)return;
      const pair=el('section',null,'exchange');
      const p=el('p',answer.answer);p.dataset.answer='';
      pair.append(el('div',text,'user-question'),p);
      const refs=answer.referenceIds;
      for(const key of refs){
        const x=report.evidence.find(v=>v.id===key);
        if(!x)continue;
        const b=buttons('核对'+names[x.cause]+(x.against?' · 反证':' · 支持')+' · '+x.count+' 条记录',()=>showProof(key),'ref');
        b.dataset.proof=key;pair.append(b);
      }
      if(input.value.trim()===text)input.value='';
      box.append(pair);
      while(box.childElementCount>10)box.firstElementChild.remove();
      topicView(answer.topic);
      suggestions(answer.suggestions.slice(0,3));
      write('chat-status',box.childElementCount>=10?'只在本页保留最近 10 次问答。':'');
      box.scrollTop=box.scrollHeight;
    }catch{if(current()===work)write('chat-status','未能核对这条问题，请确认当前报告后重试。')}
    finally{
      if(current()===work){get('send').disabled=false;get('end-topic').disabled=false}
    }
  });
}
