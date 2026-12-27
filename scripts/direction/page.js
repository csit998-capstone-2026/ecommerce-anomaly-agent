export function launchOffline(samples,table,inspect,compute,display){
  const $=s=>document.querySelector(s),put=(s,t)=>{$(s).textContent=t};
  const make=(tag,value)=>{
    const el=document.createElement(tag);
    if(value!=null)el.textContent=value;
    return el;
  };
  let attempt=0;
  function reset(){
    attempt++;
    $('#dr-clear').hidden=true;
    $('#dr-body').replaceChildren();
    $('#dr-truth').hidden=true;$('#dr-truth').open=false;put('#dr-truth p','');
    const a=$('#dr-download');
    if(a.hasAttribute('href'))URL.revokeObjectURL(a.href);
    a.hidden=true;a.removeAttribute('href');a.removeAttribute('download');
    $('#dr-error').hidden=true;put('#dr-error','');put('#dr-product','');put('#dr-period','');
    for(const b of document.querySelectorAll('[data-example]'))b.setAttribute('aria-pressed','false');
    return attempt;
  }
  function show(name,d,output){
    put('#dr-product',name);
    const dates=w=>w.start+' 至 '+w.end;
    put('#dr-period','对照 '+dates(d.baselineWindow)+'　观察 '+dates(d.anomalyWindow));
    display($('#dr-body'),output);
  }
  function activate(index){
    const s=samples[index];
    reset();
    $('#dr-list').children[index].setAttribute('aria-pressed','true');
    show(s.name,s.input.diagnosisCase,s.review);
    $('#dr-truth').hidden=false;put('#dr-truth p',s.explanation);
    const a=$('#dr-download'),file=new Blob([JSON.stringify(s.input,null,2)+'\n'],{type:'application/json'});
    a.download='exercise-'+(index+1)+'.json';a.href=URL.createObjectURL(file);a.hidden=false;
  }
  samples.forEach((sample,i)=>{
    const b=make('button',sample.label);
    b.type='button';b.prepend(make('span',String(i+1).padStart(2,'0')));
    b.dataset.example=sample.key;b.onclick=()=>activate(i);$('#dr-list').append(b);
  });
  $('#dr-clear').onclick=()=>{
    activate(0);$('#dr-list').firstElementChild.focus();
  };
  const input=$('#dr-file');
  $('#dr-upload').onclick=()=>input.click();
  input.onchange=async()=>{
    const file=input.files?.[0];
    if(!file)return;
    input.value='';
    const key=reset();put('#dr-product','正在核对报告…');
    try{
      if(file.size>12*1024*1024)throw Error();
      const bytes=await file.text();
      if(key!==attempt)return;
      const data=JSON.parse(bytes),answer=inspect(data,compute);
      const {diagnosisCase:d}=data;
      show((data.synthetic===true?'合成报告 · ':'本地报告 · ')+d.storeId+' / '+d.skuId,d,answer);
      $('#dr-clear').hidden=false;
    }catch{
      if(key!==attempt)return;
      reset();put('#dr-product','未能打开报告');
      put('#dr-error',file.size>12*1024*1024?'文件超过 12 MiB，请选择较小的完整单商品报告。':
        '请在已完成的工作台任务旁下载“报告 JSON”，再选择文件。原始日报和不一致的报告无法复核。');
      $('#dr-error').hidden=false;
    }
  };
  const fmt=n=>n.toLocaleString('zh-CN');
  const columns={correct:'正确动作',wrong:'误报',missed:'漏答',reads:'读取次数'};
  function compare(){
    const loose=$('#dr-target').value==='loose';
    const {methods:m,eligible}=loose?table.loose:table.all;
    const lead=make('h3','定向复核比原流程多答对 '+fmt(m.selected.correct-m.adaptive.correct)+' 例，漏答增加 '+fmt(m.selected.missed-m.adaptive.missed)+' 例');
    const note=make('p',(loose?'主要影响至少覆盖一半少售量且严格大于每项其他影响。':'主要影响至少覆盖一半少售量，其他每项影响都须低于五分之一。')+
      '可明确方向的有 '+fmt(eligible)+' 例。自然波动、关键数据被遮挡等仍需保留判断。');
    $('#dr-explain').replaceChildren(lead,note);$('#dr-score').replaceChildren();
    function group(label,entries,emphasis){
      const grid=make('table');
      grid.setAttribute('aria-label',label);
      const head=grid.createTHead().insertRow();
      for(const v of ['方法',...Object.values(columns)]){
        const title=make('th',v);title.scope='col';head.append(title);
      }
      const body=grid.createTBody();
      for(const [k,name] of entries){
        const row=body.insertRow(),title=make('th',name);
        if(k===emphasis)row.setAttribute('data-choice','');
        title.scope='row';row.append(title);
        for(const [key,caption] of Object.entries(columns)){
          const cell=row.insertCell();cell.dataset.label=caption;cell.textContent=fmt(m[k][key]);
        }
      }
      $('#dr-score').append(make('h3',label),grid);
    }
    group('M5　按需读取，最多六次',[
      ['adaptive','原自适应流程'],['existing','只复核已有证据'],['selected','定向补查订单并复核'],
      ['allOrders','符合条件就查订单并复核'],['selectedRaw','定向补查后只看全期'],['adaptiveCut','开发批分数门槛']
    ],'selected');
    group('M4　统一提供六个指标',[
      ['full','原判断'],['fullDual','只核对双降'],['fullLate','只核对期末缺口'],['fullGuard','两项都核对并逐个去掉星期几复算'],
      ['fullRaw','两项都核对，只看全期'],['fullCut','开发批分数门槛']
    ],'fullGuard');
  }
  function view(study){
    $('#dr-review').setAttribute('aria-pressed',String(!study));
    $('#dr-results').setAttribute('aria-pressed',String(study));
    $('#dr-work').hidden=study;$('#dr-study').hidden=!study;
    if(study)compare();
  }
  $('#dr-review').onclick=()=>view(false);
  $('#dr-results').onclick=()=>view(true);
  $('#dr-target').onchange=compare;
  activate(0);
}
