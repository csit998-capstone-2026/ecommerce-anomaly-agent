function mountStock({current,selected,channel,command,artifact,controls}){
  const panel=byId('stock-review'),flags=byId('stock-flags'),button=byId('stock-run');
  let work,plan,dates=[],at,next=-1;
  function stop(){
    const old=work;work=null;old?.end();
    at=null;dates=[];next=-1;
    flags.replaceChildren();byId('stock-paths').replaceChildren();byId('stock-strategy').open=false;
    for(const id of ['stock-status','stock-result','stock-actions','stock-options'])byId(id).replaceChildren();
    for(const id of ['stock-running','stock-output'])show(id,false);
    show('stock-run',true);
  }
  function clear(){
    stop();plan=null;panel.open=false;panel.hidden=true;
    write('stock-scope','');
  }
  function begin(p){
    clear();
    if(!p.slots.some(x=>x.metric==='stock_on_hand'))return;
    const r=selected();
    const message=!['investigate','uncertain','joint'].includes(r.outcome)?'先确认两段销量可比并达到异常降幅。':
      p.conflictCount?'请先解决同日记录冲突。':
      p.total>6||r.coverage>512?'试算限 6 个缺日和 512 行已读数据。':
      p.slots.some(x=>x.window!=='anomaly'||x.metric!=='stock_on_hand')?'只在缺报集中于观察期库存时试算。请先核对其他缺口。':'';
    panel.hidden=false;write('stock-scope',message);
    show('stock-controls',!message);
    if(!message)plan=p;
  }
  function explain(k){
    if(k.startsWith('read:'))return '需要再查'+names[k.slice(5)];
    if(Object.hasOwn(labels,k))return labels[k];
    const [cause,later]=k.split('+');
    return '优先核对'+names[cause]+(later?'，再看后续缺货':'');
  }
  function render(){
    let z=0,p=0;
    const inputs=[...flags.querySelectorAll('input:checked')];
    for(const [i,input] of inputs.entries()){
      if(input.value==='zero')z|=1<<i;
      if(input.value==='positive')p|=1<<i;
    }
    const state=at(z,p);next=state.next;
    inputs.forEach((x,n)=>x.closest('fieldset').classList.toggle('stock-next',n===next));
    const lead=next<0?'这些组合的排查方向一致':'等权试算 · 先核对 '+dates[next];
    const remaining=state.size+' 种组合 · '+state.actions.length+' 种排查方向';
    byId('stock-result').replaceChildren(el('strong',lead),el('span',remaining));
    byId('stock-actions').replaceChildren(...state.actions.map(k=>el('li',explain(k))));
    const text=byId('stock-options');
    if(next<0){
      text.textContent='按这些标记，剩余日期不会改变这里列出的动作。仍需据实补录并重新诊断。';
    }else{
      const zero=at(z|1<<next,p),positive=at(z,p|1<<next);
      const choice=branch=>branch.next<0?explain(branch.actions[0]):'剩 '+branch.actions.length+' 种方向';
      text.textContent='当天库存为零，'+choice(zero)+'。当天有货，'+choice(positive)+
        '。各组合平均核对 '+amount(state.sum/state.size)+' 天，最多 '+state.worst+' 天。';
    }
    show('stock-strategy',next>=0);
    const list=byId('stock-paths');list.replaceChildren();
    for(const o of state.options){
      const row=el('li');
      row.append(el(o.day===next?'strong':'span',dates[o.day]),el('span',o.sum+' ÷ '+state.size+' ≈ '+
        amount(o.sum/state.size)+' 天'),el('span','最多 '+o.worst+' 天'));
      list.append(row);
    }
    if(next<0)byId('stock-strategy').open=false;
    write('stock-jump',next>=0?'到这天填实际件数 ↓':'回到实际补录表 ↓');
  }
  function ready(table){
    const ordered=plan.slots.map(x=>x.observedDate).sort();
    if(JSON.stringify(ordered)!==JSON.stringify(table.dates)||table.actions.length!==2**ordered.length)throw Error();
    at=stockTree(table.actions);dates=ordered;
    for(const [n,d] of dates.entries()){
      const row=el('fieldset'),group=el('div'),name='stock-flag-'+n;
      row.append(el('legend',d),group);
      for(const [word,value] of [['未知',''],['零库存','zero'],['有货','positive']]){
        const item=el('label'),input=el('input');
        input.type='radio';input.name=name;input.id=name+'-'+(value||'unknown');input.value=value;
        input.checked=!value;input.addEventListener('change',render);
        item.append(input,el('span',word));group.append(item);
      }
      flags.append(row);
    }
    render();show('stock-running',false);show('stock-output',true);
    if(button.getRootNode().activeElement===byId('stock-stop'))byId('stock-result').focus({preventScroll:true});
  }
  function error(){
    stop();write('stock-status','试算中断或数据不符合条件。可重试，也可以继续在下方据实补录。');
  }
  async function run(){
    if(!panel.open||!plan||work||at)return;
    const report=selected(),owner=current();
    write('stock-status','');show('stock-running',true);
    button.hidden=true;byId('stock-stop').focus({preventScroll:true});
    let active;
    const live=()=>work===active&&plan&&current()===owner&&report===selected()&&panel.open;
    try{
      active=channel({scope:true,alive:w=>work===w,fail:error});work=active;
      const file=await artifact();if(!live())return;
      const table=await active.send(command({type:'stock',report:file,slots:plan.slots}));
      if(live())ready(table);
    }catch{if(!active||live())error()}
    finally{if(work===active){work=null;active?.end()}}
  }
  on('stock-run',run);
  on('stock-stop',()=>{stop();button.focus()});
  on('stock-back',()=>{
    const summary=byId('stock-result');
    summary.focus({preventScroll:true});summary.scrollIntoView({block:'start'});
  });
  on('stock-reset',()=>{
    for(const input of flags.querySelectorAll('input'))if(!input.value)input.checked=true;
    render();byId('stock-result').focus();
  });
  on('stock-jump',()=>{
    if(!plan)return;
    const index=next<0?0:plan.slots.findIndex(x=>x.observedDate===dates[next]);
    const field=controls()[index];
    if(field){field.focus({preventScroll:true});field.scrollIntoView({block:'center'})}
  });
  on('stock-toggle',()=>{if(panel.open)stop()});
  panel.addEventListener('toggle',()=>{if(!panel.open)stop()});
  return {begin,clear};
}
