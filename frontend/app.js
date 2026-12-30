
(function () {
  'use strict';
  const $=selector=>document.querySelector(selector);
  const v=StoreViews,main=$('#content'),dialog=$('#detail');
  const ask=days=>'为什么我们店铺最近 '+days+' 天的销量下降了？';
  const defaults=()=>({span:7,slots:3,budget:640,limit:2});
  const s={data:StoreData.demo(),params:defaults(),question:ask(7),selected:0,impact:false,
    search:'',page:1,sort:'loss',filter:'alert',view:'overview',step:0};
  let timer;

  function inform(msg) {
    const el=$('#notice');
    el.textContent=msg;el.hidden=false;
    clearTimeout(timer);timer=setTimeout(()=>el.hidden=true,3500);
  }
  function run(reset=false) {
    s.report=StoreDiagnosis.run(s.data,s.params);
    if(reset) Object.assign(s,{selected:0,impact:false,search:'',page:1,sort:'loss',filter:s.report.flagged.length?'alert':'all'});
  }
  function render() {
    $('#top').innerHTML=v.top(s);
    main.innerHTML=v[s.view](s);
    document.title=$('h1').textContent+' · 商流诊断';
  }
  function route() {
    if(location.hash==='#content' && main.hasChildNodes()) {main.focus();return;}
    const found=/^#(overview|flow|compare)(?:\/M([1-5]))?$/.exec(location.hash);
    if(dialog.open) dialog.close();
    if(location.hash && location.hash!=='#overview')$('#notice').hidden=true;
    s.view=found?.[1]||'overview';
    s.step=found?.[2]?Number(found[2])-1:0;
    render();
    main.focus({preventScroll:true});window.scrollTo(0,0);
  }
  function navigate(hash) {
    if(location.hash===hash) route();
    else location.hash=hash;
  }
  function updateTable(focus) {
    $('#products-table').innerHTML=v.table(s);
    if(focus)$('#products-table [data-action="'+focus+'"]:not(:disabled)')?.focus({preventScroll:true});
  }
  function open(markup) {
    dialog.innerHTML=markup;
    if(!dialog.open)dialog.showModal();
    dialog.scrollTop=0;dialog.querySelector('button').focus({preventScroll:true});
  }
  function save(body,name,type) {
    const url=URL.createObjectURL(new Blob([body],{type:type+';charset=utf-8'}));
    const link=document.createElement('a');link.href=url;link.download=name;
    document.body.appendChild(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),10000);
  }
  function replaceData(data) {
    s.data=data;s.params=defaults();s.question=ask(7);
    run(true);navigate('#overview');
    inform((data.sample?'已恢复合成示例':'已载入本地日报')+' · '+data.products.length+' 款商品');
  }

  dialog.addEventListener('close',()=>{if(!dialog.open)dialog.replaceChildren();});
  window.addEventListener('hashchange',route);
  document.addEventListener('click',event=>{
    if(event.target.closest('.skip')) {
      event.preventDefault();main.focus();return;
    }
    const action=event.target.closest('[data-action]')?.dataset.action;
    if(!action)return;
    const [key,id]=action.split(':');
    switch(key) {
      case 'data': open(v.dataSheet(s));break;
      case 'demo': replaceData(StoreData.demo());break;
      case 'close': dialog.close();break;
      case 'group': open(v.groupSheet(s.report,s.report.groups.find(g=>g.id===Number(id)),s.view==='flow'&&s.step===3));break;
      case 'product': open(v.productSheet(s.report,s.report.items[Number(id)]));break;
      case 'template': save(StoreData.exportCSV(StoreData.demo()),'店铺日报示例.csv','text/csv');break;
      case 'download': save(v.reportText(s),'销量诊断-'+s.data.end+'-'+s.params.span+'天.txt','text/plain');break;
      case 'sort': s.sort=s.sort==='loss'?'fall':'loss';s.page=1;updateTable(key);break;
      case 'next': s.page++;updateTable(key);break;
      case 'prev': s.page--;updateTable(key);break;
      case 'impact': s.impact=!s.impact;render();$('[data-action="impact"]').focus({preventScroll:true});break;
    }
  });
  dialog.addEventListener('click',event=>{
    if(event.target!==dialog)return;
    const rect=dialog.getBoundingClientRect();
    if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)dialog.close();
  });
  document.addEventListener('input',event=>{
    if(event.target.id==='sku-search') {
      s.search=event.target.value;s.page=1;updateTable();
    } else if(event.target.matches('#question input')) {
      $('#question-error').hidden=true;
    }
  });
  document.addEventListener('change',async event=>{
    const target=event.target,key=target.dataset.select;
    if(target.id==='file') {
      const file=target.files?.[0];
      if(!file)return;
      const msg=$('#file-error');
      try {
        if(file.size>5*1024*1024)throw Error('文件过大，请选择不超过 5 MB 的日报。');
        const data=StoreData.readCSV(await file.text());
        if(dialog.open && target.isConnected)replaceData(data);
      } catch(error) {
        msg.textContent=error.message;msg.hidden=false;target.value='';
      }
      return;
    }
    if(!key)return;
    if(key==='filter') {s.filter=target.value;s.page=1;updateTable();return;}
    if(key==='selected') {s.selected=+target.value;s.impact=false;}
    else {
      s.params[key]=+target.value;
      if(key==='span')s.question=ask(s.params.span);
      run(key==='span');
    }
    render();
    $('[data-select="'+key+'"]')?.focus({preventScroll:true});
  });
  document.addEventListener('submit',event=>{
    if(event.target.id!=='question')return;
    event.preventDefault();
    const question=$('#question input').value.trim();
    const span=question.match(/([0-9]+|[一二三四五六七八九十两]+)\s*[天日]/);
    const count=span?Number(({三:3,七:7})[span[1]]||span[1]):s.params.span;
    if(!/销量|少卖|销售件数|卖出|成交件数/.test(question)||![3,7].includes(count)
       ||/月|季度|去年|上周|昨天|明天|今天|预测|明年/.test(question)) {
      const msg=$('#question-error');
      msg.textContent='第一版支持近 3 天或 7 天的店铺销量诊断。试试“为什么最近 7 天的销量下降了？”';
      msg.hidden=false;return;
    }
    s.question=question;s.params.span=count;
    run(true);navigate('#flow/M1');
  });
  run(true);route();
})();
