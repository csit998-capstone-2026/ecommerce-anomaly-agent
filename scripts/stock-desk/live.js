// Extends the accessory service only. The existing review form remains the
// sole owner of editable fields, pending revisions and receipts.
function attachStockDesk(reportSource,config){
  const area=document.getElementById('review-panel');
  if(!area)return;
  const view=document.getElementById('view-workbench');
  const locate=()=>area.querySelector('#supplement-form');
  const fingerprint=()=>JSON.stringify(reportSource.current());
  let active;
  function refresh(){
    const details=locate(),scope=view.hidden||area.hidden?null:reportSource.current(),key=JSON.stringify(scope);
    if(active?.details===details&&active?.key===key)return;
    active?.release();active=null;
    if(!details||!scope)return;
    const form=details.querySelector('form'),upload=form?.querySelector('#review-upload');
    if(!upload||!form.querySelector('[data-day]'))return;
    try{
      sourcePath(scope);
      active={key,details,release:mount(scope,key,details,form,upload)};
    }catch{details.querySelector('#desk-supplement-tools')?.remove()}
  }
  const observer=new MutationObserver(refresh);
  observer.observe(area,{childList:true,attributes:true,attributeFilter:['hidden']});
  observer.observe(view,{attributes:true,attributeFilter:['hidden']});
  window.addEventListener('pagehide',()=>{active?.release();active=null});
  window.addEventListener('pageshow',refresh);
  reportSource.subscribe(refresh);refresh();

  function mount(scope,key,details,form,upload){
    const owner=new AbortController(),host=document.createElement('div');
    host.id='desk-supplement-tools';
    const shadow=host.attachShadow({mode:'open'});
    const style=document.createElement('style');
    style.textContent=config.style;
    // Only the checked-in, build-time checked static template is parsed.
    const tree=new DOMParser().parseFromString(config.sheet,'text/html');
    shadow.append(style,...tree.body.childNodes);
    const byId=id=>shadow.getElementById(id);
    const el=(tag,text,cls)=>{
      const node=document.createElement(tag);
      if(text!=null)node.textContent=text;
      if(cls)node.className=cls;
      return node;
    };
    const write=(id,text)=>byId(id).textContent=text;
    const show=(id,yes)=>byId(id).hidden=!yes;
    const on=(id,fn)=>byId(id).addEventListener('click',fn);
    const amount=value=>Number(value.toFixed(2)).toLocaleString('zh-CN');
    const listen=(target,name,action)=>target.addEventListener(name,action,{signal:owner.signal,capture:true});
    const collect=()=>[...form.querySelectorAll('.review-entries input[data-day][data-metric]')];
    const inputs=collect(),fields=inputs.map(input=>({metric:input.dataset.metric,observedDate:input.dataset.day}));
    const mark=binding(scope,fields);
    const slots=fields.map(x=>({...x,window:x.observedDate>=scope.after.start&&
      x.observedDate<=scope.after.end?'anomaly':'baseline'}));
    const current=()=>{
      if(owner.signal.aborted||!host.isConnected||!details.open||details!==locate()||
        key!==fingerprint()||view.hidden||area.hidden||!form.contains(upload))return false;
      const now=collect();
      return now.length===inputs.length&&now.every((input,i)=>input===inputs[i]&&
        input.dataset.metric===fields[i].metric&&input.dataset.day===fields[i].observedDate);
    };
    const empty=()=>current()&&!form.querySelector('#revision-preview').disabled&&
      [...inputs,...form.querySelectorAll('.review-origin input')].every(x=>!x.disabled&&!x.value&&!x.validity.badInput);
    const warning='当前草稿已有内容或正在处理。请保留原草稿，或确认清空后再核对。';

    function job(){
      const local=new AbortController();
      let worker;
      function end(){local.abort();worker?.terminate();worker=undefined}
      async function send({type,sheet}){
        const signal=AbortSignal.any([local.signal,owner.signal,AbortSignal.timeout(45000)]);
        try{
          if(!current())throw refusal();
          const res=await fetch(sourcePath(scope),{signal,cache:'no-store',redirect:'error',
            mode:'same-origin',headers:{'X-Review-Stock':'1'}});
          if(!res.ok)throw Error('当前任务已不可用，请检查复核状态或重新打开报告。');
          const job=await boundedRecord(res);
          if(!current()||!job.size||job.size>32*1048576||signal.aborted)throw refusal();
          const url=URL.createObjectURL(new Blob([config.worker],{type:'text/javascript'}));
          try{worker=new Worker(url)}finally{URL.revokeObjectURL(url)}
          return await new Promise((resolve,reject)=>{
            const fail=()=>reject(refusal());
            signal.addEventListener('abort',fail,{once:true});
            worker.onerror=e=>{e.preventDefault();fail()};
            worker.onmessageerror=fail;
            worker.onmessage=({data:m})=>{
              if(!current()||signal.aborted||m?.seq!==1)return fail();
              if(m.error)return reject(Error(m.error));
              resolve(m.data);
            };
            worker.postMessage({seq:1,action:{type,sheet,scope,fields,job}});
          });
        }finally{end()}
      }
      return {end,send};
    }

    // STOCK_PANEL
    const stock=mountStock({current:()=>current()?scope:null,selected:()=>scope,controls:()=>inputs,
      command:a=>a,artifact:async()=>null,channel:job});
    const start=()=>stock.begin({slots,total:slots.length});
    const file=byId('desk-daily-file'),status=byId('desk-csv-status'),proof=byId('desk-csv-proof');
    const example=scope.version===config.example.version;
    show('desk-example-sheet',example);
    let pending,prepared,applying=false;
    function notice(text='',warn=false){
      status.classList.toggle('warn',warn);
      status.textContent=text;
    }
    function busy(active){
      for(const id of ['desk-check-sheet','desk-example-sheet','desk-adopt','desk-download'])byId(id).disabled=active;
      show('desk-cancel',active);
      byId('desk-sheets').setAttribute('aria-busy',String(active));
    }
    const cancel=byId('desk-cancel');
    function focus(node){
      node.focus({preventScroll:true});
      node.scrollIntoView({block:'center',behavior:'instant'});
    }
    function reset(text='',warn=false){
      const follow=text&&shadow.activeElement===cancel;
      pending?.end();pending=null;prepared=null;busy(false);
      file.value='';proof.replaceChildren();show('desk-csv-result',false);
      notice(text,warn);
      if(follow)focus(status);
    }
    function obsolete(){
      if(applying)return;
      reset(pending||prepared?'草稿已变化，需重新核对日报。':'');
    }
    function explain(error){
      const text=error?.message;
      return typeof text==='string'&&text.length<=180&&/[\u4e00-\u9fff]/u.test(text)&&!/[<>\\]/.test(text)?
        text:'本次核对未能完成。请检查连接，再重新核对。';
    }
    function preview(result){
      const {count,conflicts,stats,selected,zero}=result;
      if(count){
        const {line,date,metric}=conflicts[0];
        return reset('发现 '+count+' 处冲突。请核对第 '+line+' 行 '+date+' 的'+names[metric]+'。整批未带入。',true);
      }
      const description='核对到本商品 '+stats.days+' 天，'+stats.equal+' 项与报告一致。'+
        (stats.other?'跳过其他商品或门店 '+stats.other+' 行。':'')+
        (stats.skipped?'另有 '+stats.skipped+' 项指标未经本次诊断读取。':'');
      if(!selected.length)return reset(description+'本次清单中没有可补充的数据。');
      const text=filledChecklist({reviewSheet:nativeReview,planSheetFill:nativeFill,decimal,metricValue:csv.metricValue},
        scope,fields,result);
      prepared={text,mark};
      notice('可补充 '+selected.length+' 条，其中 '+zero+' 条为零。'+description+'请先对照原表。');
      const table=el('table'),head=el('thead'),body=el('tbody'),row=el('tr');
      for(const title of ['原表行','营业日','指标','核对值']){
        const cell=el('th',title);cell.scope='col';row.append(cell);
      }
      head.append(row);table.append(head,body);
      for(const {position,line,value} of selected){
        const {metric,observedDate}=fields[position],entry=el('tr');
        const showValue=metric==='promotion_active'?(value==='1'?'1 · 是':'0 · 否'):value+units[metric];
        for(const v of [line,observedDate,names[metric],showValue])entry.append(el('td',v));
        body.append(entry);
      }
      proof.replaceChildren(table);proof.scrollTop=0;
      show('desk-adopt',true);show('desk-download',true);show('desk-csv-result',true);
    }

async function action(sheet){
      const adopted=sheet===undefined,choice=prepared;
      if(pending||!current()||adopted&&!choice)return;
      if(!empty())return reset(warning,true);
      if(!adopted){
        reset();
        if(!sheet.size||sheet.size>1048576)return notice('请选择非空且不超过 1 MiB 的 CSV 日报。',true);
      }
      const follow=!!shadow.activeElement;
      const work=job();pending=work;busy(true);
      if(follow)focus(cancel);
      notice(adopted?'正在复查报告是否已有新版…':'正在本机对照日报和当前报告…');
      try{
        const result=await work.send({type:adopted?'verify':'sheet',sheet});
        if(pending!==work||!current())return;
        if(!empty())return reset(warning,true);
        if(!adopted)return preview(result);
        if(!result.ok||prepared!==choice||choice.mark!==mark)throw refusal();
        try{
          const transfer=new DataTransfer();
          const pack=new File([choice.text],'review.csv',{type:'text/csv'});
          transfer.items.add(pack);upload.files=transfer.files;
          if(upload.files?.length!==1||upload.files[0].size!==pack.size)throw refusal();
        }catch{
          notice('浏览器无法直接带入。请下载已填清单，再用下方“从清单填入草稿”打开。',true);
          show('desk-adopt',false);return;
        }
        const reveal=shadow.activeElement===cancel;
        applying=true;
        try{upload.dispatchEvent(new Event('change',{bubbles:true}))}finally{applying=false}
        reset('已交给下方清单核对。请检查填入结果，补全来源和时间。');
        if(reveal)focus(form.querySelector('#review-import'));
      }catch(error){
        if(pending===work&&current())reset(explain(error),true);
      }finally{
        work.end();
        if(pending===work){
          const follow=shadow.activeElement===cancel;
          pending=null;busy(false);
          if(!current())reset();
          else if(follow)focus(status);
        }
      }
    }
    on('desk-check-sheet',()=>{
      if(!empty())return reset(warning,true);
      reset();file.click();
    });
    file.addEventListener('change',()=>{
      const sheet=file.files[0];file.value='';
      if(sheet)void action(sheet);
    });
    on('desk-example-sheet',()=>{if(example)void action(new Blob([config.example.csv]))});
    on('desk-adopt',()=>void action());
    on('desk-download',()=>{
      if(pending||!prepared||prepared.mark!==mark||!current())return;
      if(!empty())return reset(warning,true);
      const link=el('a');
      const url=URL.createObjectURL(new Blob([prepared.text],{type:'text/csv;charset=utf-8'}));
      link.href=url;link.download='review-'+scope.id.slice(4,12)+'.csv';
      try{shadow.append(link);link.click()}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),10000)}
    });
    on('desk-cancel',()=>{reset('已停止核对。');byId('desk-check-sheet').focus()});
    on('desk-dismiss',()=>{reset();byId('desk-check-sheet').focus()});
    function close(){reset();stock.clear()}
    listen(details.querySelector('summary'),'click',()=>{if(details.open)close();else start()});
    listen(details,'toggle',event=>{
      if(event.target!==details)return;
      if(!details.open)close();else if(byId('stock-review').hidden)start();
    });
    for(const event of ['input','change','submit'])listen(form,event,obsolete);
    listen(form,'click',event=>{
      const id=event.target.closest('button')?.id;
      if(['revision-confirm','revision-clear','revision-undo','revision-preview','review-revert','fill-demo','review-import'].includes(id))
        obsolete();
      if(id==='revision-confirm')stock.clear();
    });
    form.before(host);start();
    return ()=>{owner.abort();close();host.remove()};
  }
}
