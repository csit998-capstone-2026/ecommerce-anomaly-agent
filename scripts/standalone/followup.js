function mountUpdates({current,selected,channel,command,publish,stock,download}){
  const pop=byId('update'),form=byId('update-form'),note=byId('update-note');
  const controls=()=>Array.from(form.querySelectorAll('[data-slot]'));
  const fields={source:'update-source',updated:'update-time',fetched:'update-fetched'};
  const reason={absent:'无记录',missing:'缺报',stale:'来源过期',error:'读取失败'};
  let archive,original,candidate,plan,approved,busy=false,round=0;
  async function artifact(){
    if(selected().phase==='archive')return archive;
    return new Blob([await current().send(command({type:'export',which:'report'}))]);
  }
  const daily=mountDaily({current,selected,controls,fields,channel,download,stock,command,invalidate:edit,artifact});
  const probe=mountStock({current,selected,channel,command,artifact,controls});
  function clearPreview(){
    approved=null;round++;
    show('update-preview',false);byId('update-details').replaceChildren();
    show('update-error',false);write('update-error','');
    byId('preview-update').disabled=false;
  }
  function stop(){
    const prev=candidate;candidate=null;prev?.end();
    busy=false;plan=null;daily.clear();probe.clear();clearPreview();form.reset();
    for(const k of ['update-note','update-scope','update-slots','update-zone','update-progress'])byId(k).replaceChildren();
    for(const k of ['update-form','update-busy','fill-update'])show(k,false);
  }
  function abandon(){
    stop();if(pop.open)pop.close();
  }
  function clear(){
    abandon();archive=original=null;
    byId('delta-body').replaceChildren();show('delta',false);show('start-update',false);
  }
  function error(e){
    const tag=byId('update-error');
    tag.textContent=e?.message??'操作中断，请返回原报告重试。';
    tag.hidden=false;tag.focus();
  }
  function failed(e){
    stop();error(e);
    note.append(el('p','已保留当前报告。关闭后可以重新补查。'));
  }
  function edit(){
    clearPreview();
    const work=candidate;
    if(work&&!busy&&plan)work.send(command({type:'revoke'})).catch(()=>{if(candidate===work)failed()});
  }
  function showPlan(p){
    plan=p;note.replaceChildren();pop.scrollTop=0;
    if(!p.bulkRequired)updateLabel({remaining:p.total,conflicts:p.conflictCount});
    if(p.bulkRequired){
      note.append(el('p','单段超过 366 天，请回原报表拆分后再导入。'));return;
    }
    if(p.conflictCount){
      const items=p.conflicts.map(x=>x.observedDate+' '+names[x.metric]).join('、');
      note.append(el('p','另有 '+p.conflictCount+' 项同日数据冲突，不能直接覆盖。请核对原表后重新导入。示例有 '+items+'。','notice warn'));
    }
    if(!p.total){
      const read=[...new Set(selected().reads)].map(k=>names[k]).join('、');
      note.append(el('p','本次已读取的指标没有可以补录的空缺。'),
        el('p','已核对'+read+'。未读取的指标请在原表中确认。','muted'));return;
    }
    const rest=p.total>p.slots.length?'先列出前 '+p.slots.length+' 项，完成后可继续。':'';
    note.append(el('p','已读数据有 '+p.total+' 项可补。'+rest+'只填同一来源已核实的值，未知留空，确认是零请填 0。'));
    show('fill-update',!!p.example);
    const host=byId('update-slots');
    for(const [i,x] of p.slots.entries()){
      const title=names[x.metric]+(units[x.metric]?'（'+units[x.metric].trim()+'）':'');
      const label=el('label',x.observedDate+'　'+title);
      const tag=x.priority==='onset'?' · 先核对初跌日期':'';
      label.append(el('small',(x.window==='anomaly'?'观察期':'对照期')+' · '+reason[x.reason]+tag));
      const control=el(x.metric==='promotion_active'?'select':'input');
      control.dataset.slot=String(i);
      if(control.tagName==='SELECT'){
        control.add(new Option('待确认',''));control.add(new Option('有促销','1'));control.add(new Option('无促销','0'));
      }else{
        control.inputMode=x.metric==='price'?'decimal':'numeric';control.maxLength=128;
        control.placeholder='尚未核实';
      }
      label.append(control);host.append(label);
    }
    write('update-zone','按 '+Intl.DateTimeFormat().resolvedOptions().timeZone+' 当地时间填写，以实际来源的时刻为准。');
    probe.begin(p);daily.begin(p);show('update-form',true);
  }
  function progress(e){
    const where=e.metric?' · '+names[e.metric]:'';
    write('update-progress','第 '+e.step+' 步'+(e.kind==='stop'?' · 正在核对新报告':where));
  }
  async function start(){
    const r=selected(),parent=current();
    if(!r||!parent||pop.open||r.phase==='archive'&&!original)return;
    stop();
    pop.showModal();pop.scrollTop=0;
    write('update-scope',r.scope.storeId+' / '+r.scope.skuId+' · '+kind(r.synthetic));
    write('update-note','正在复核原件和本次已读的指标…');
    let work=null;
    try{
      work=channel({alive:w=>candidate===w,fail:()=>failed(),progress});
      candidate=work;
      const exported=async which=>new Blob([await parent.send(command({type:'export',which}))]);
      const [file,data]=r.phase==='archive'?[archive,original]:await Promise.all([exported('report'),exported('input')]);
      if(current()!==parent||candidate!==work)return;
      const p=await work.send(command({type:'prepare',file,original:data}));
      if(current()===parent&&candidate===work)showPlan(p);
    }catch(e){if(current()===parent&&candidate===work)failed(e)}
  }
  function contents(){
    const f={values:controls().map(x=>x.value)};
    for(const [name,id] of Object.entries(fields))f[name]=byId(id).value;
    return f;
  }
  function details(x){
    approved=x.ticket;
    const {source,sourceUpdatedAt,fetchedAt,entries}=x.change;
    const panel=byId('update-details');
    panel.replaceChildren(el('strong',entries.length+' 项 · '+source));
    for(const e of entries){
      const v=e.metric==='promotion_active'?(e.value?'有促销':'无促销'):e.value+units[e.metric];
      panel.append(el('p',e.observedDate+'　'+names[e.metric]+'　'+v));
    }
    panel.append(el('p','更新 '+sourceUpdatedAt+'　获取 '+fetchedAt+'（UTC）','muted'),
      el('p','原件 '+approved.parentVersion.slice(0,12)+' → 补查后 '+approved.childVersion.slice(0,12),'muted'));
    show('update-preview',true);
    byId('confirm-update').focus();
  }
  function updateLabel(scope){
    const label=!scope?'核对并补充缺报日期':scope.remaining?'已读指标可补 '+scope.remaining+' 项':
      scope.conflicts?'查看 '+scope.conflicts+' 项冲突及核对范围':'查看已读指标的核对范围';
    const arrow=el('span','→');arrow.setAttribute('aria-hidden','true');
    byId('start-update').replaceChildren(label+' ',arrow);
  }
  function present(r){
    updateLabel(r.delta);show('start-update',r.phase!=='archive');
    if(!r.delta)return;
    const {previous:p,changes:list,remaining,conflicts}=r.delta;
    const items=list.slice(0,3).map(x=>x.observedDate+' '+names[x.metric]).join('，');
    const text=remaining?'新报告还有 '+remaining+' 项可补。':'新报告已读指标没有其他可补空缺。';
    byId('delta-body').replaceChildren(
      el('strong','上版'+titleOf(p)+'　→　本次'+titleOf(r)),
      el('p','本次补充 '+list.length+' 项，含 '+items+(list.length>3?' 等':'')+'。'+deltaLine(p,r)+text+
        (conflicts?'另有 '+conflicts+' 项冲突。':'')),
      el('p',p.inputVersion.slice(0,12)+' → '+r.inputVersion.slice(0,12)+' · 离线复核仅保留最近两版，请及时下载。','muted')
    );
    show('delta',true);
  }
  on('start-update',start);on('cancel-update',abandon);
  pop.addEventListener('cancel',e=>{e.preventDefault();abandon()});
  pop.addEventListener('close',()=>{if(!pop.open&&candidate)stop()});
  form.addEventListener('input',e=>{
    if(e.target.id==='daily-file')return;
    daily.changed(e.target);edit();
  });
  on('fill-update',()=>{
    if(!plan?.example||busy)return;
    daily.begin(plan);edit();
    for(const [key,id] of Object.entries(fields))byId(id).value=plan.example[key];
    controls().forEach((x,i)=>x.value=plan.example.values[i]);controls()[0]?.focus();
  });
  form.addEventListener('submit',async e=>{
    e.preventDefault();if(!candidate||busy||!plan||daily.blocked()||byId('preview-update').disabled)return;
    clearPreview();
    const id=round,work=candidate;
    byId('preview-update').disabled=true;
    try{
      const v=await work.send(command({type:'preview-update',form:contents()}));
      if(candidate===work&&round===id)details(v);
    }catch(e){if(candidate===work&&round===id)error(e)}
    finally{if(candidate===work&&round===id)byId('preview-update').disabled=false}
  });
  on('confirm-update',async()=>{
    if(busy||!approved||!candidate)return;
    const work=candidate;
    const action=command({type:'confirm-update',ticket:approved,form:contents()});
    busy=true;probe.clear();
    show('update-form',false);show('update-preview',false);show('update-busy',true);
    note.replaceChildren();write('update-progress','正在重新诊断…');
    pop.scrollTop=0;byId('cancel-update').focus();
    try{
      const child=await work.send(action);
      if(candidate!==work)return;
      if(!child.revision||child.delta?.previous?.runId!==action.runId||child.delta?.previous?.inputVersion!==action.inputVersion||
        child.runId===action.runId||child.inputVersion!==action.ticket.childVersion)throw Error('前后版本未通过核对。');
      candidate=null;publish(work,child);
    }catch(e){if(candidate===work)failed(e)}
  });
  return {clear,present,archiveFile:()=>archive,archive(file){archive=file},match(file){
    abandon();original=file;show('start-update',!!file);
  }};
}
