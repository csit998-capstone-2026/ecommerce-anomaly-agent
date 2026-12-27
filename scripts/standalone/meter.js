function mountMeter({current,selected,artifact,channel,showProof}){
  const section=byId('meter'),chooser=byId('meter-choice');
  const limits=[0,16,32,48,64,128,256,512,1024];
  let running,completed;
  function clear(){
    const old=running;running=null;old?.end();completed=null;
    show('meter-retry',false);show('meter-panel',false);
    write('meter-info','');
    for(const key of ['meter-choice','meter-facts','meter-old','meter-new'])byId(key).replaceChildren();
  }
  function fail(){
    clear();show('meter-retry',true);
    write('meter-info','暂时无法核对这次试算。原诊断与导出不受影响。');
  }
  function card(target,title,cell,limit){
    const host=byId(target);
    host.classList.toggle('unclear',cell.over||cell.check);
    const detail=cell.precise?'逐句复核 '+amount(cell.bound):'保守上界 '+amount(cell.bound);
    const status=cell.over?'超出 '+amount(cell.bound-limit)+' Token':
      cell.check?'仍需完整词表复核':cell.chosen.length+' 项在额度内';
    const bar=el('progress');
    bar.max=Math.max(1,limit);bar.value=Math.min(limit,cell.bound);
    bar.setAttribute('aria-label',detail+'，正文预算 '+amount(limit));
    const line=target==='meter-old'?'估算 '+amount(cell.charge)+' · '+detail:
      detail+(cell.precise?' · 剩余 '+amount(limit-cell.bound)+' Token':'');
    host.replaceChildren(el('b',title),el('p',line),bar,el('p',status));
  }
  function draw(){
    const r=selected(),out=completed;
    if(!out||!r||out.runId!==r.runId||out.inputVersion!==r.inputVersion)return;
    const x=out.rows.find(v=>v.limit===Number(chooser.value));
    if(!x)return;
    card('meter-old','按密度估算',x.density,x.limit);
    card('meter-new','按句核算与编号估算',x.compact,x.limit);
    const list=byId('meter-facts');
    list.replaceChildren(...x.compact.chosen.map(y=>{
      const e=r.evidence.find(v=>v.id===y.id);
      const mark=e.against?'反证':e.cause===out.lead?'首位支持':'支持';
      const mode=y.mode==='full'?'全文':'摘要';
      const b=buttons(null,()=>showProof(e.id));
      b.append(el('span',mark+' · '+names[e.cause]+' · '+mode),
        el('span',e.text,'muted'),el('span','核对 '+e.count+' 条记录 →'));
      return b;
    }));
    if(!x.compact.chosen.length)list.append(el('p',x.limit?'现有额度放不下任何一条摘要。':'预算为零，没有选入证据。'));
  }
  function valid(result,report){
    if(result?.runId!==report.runId||result.inputVersion!==report.inputVersion||
      !Array.isArray(result.ids)||result.ids.length!==report.evidence.length||
      result.ids.some((id,i)=>id!==report.evidence[i].id)||!Array.isArray(result.rows)||result.rows.length!==limits.length)return false;
    return result.rows.every((x,i)=>x.limit===limits[i]&&['density','compact'].every(key=>{
      const c=x[key];
      return Array.isArray(c?.chosen)&&new Set(c.chosen.map(y=>y.id)).size===c.chosen.length&&
        c.chosen.every(y=>result.ids.includes(y.id)&&['summary','full'].includes(y.mode))&&
        [c.charge,c.bound].every(n=>Number.isSafeInteger(n)&&n>=0)&&c.charge<=x.limit&&
        (key!=='compact'||c.charge===c.bound)&&typeof c.precise==='boolean'&&
        c.over===(c.precise&&c.bound>x.limit)&&c.check===(!c.precise&&c.bound>x.limit);
    }));
  }
  async function explore(){
    const owner=current(),report=selected();
    if(!section.open||running||completed||!owner||!report)return;
    if(!report.evidence.length){write('meter-info','本报告没有可展示的归因引用，无法比较取舍。');return}
    show('meter-retry',false);write('meter-info','正在核对九档正文预算…');
    let work;
    try{
      work=channel({meter:true,alive:w=>w===running,progress:()=>{},fail});
      running=work;
      const file=await artifact();
      if(owner!==current()||work!==running)return;
      const result=await work.send({type:'cost',runId:report.runId,inputVersion:report.inputVersion,
        ids:report.evidence.map(x=>x.id),file});
      if(owner!==current()||work!==running)return;
      if(!valid(result,report))throw Error();
      completed=result;
      chooser.replaceChildren(...limits.map(n=>new Option(amount(n)+' Token',String(n))));
      chooser.value='32';write('meter-info','');
      show('meter-panel',true);draw();
    }catch{if(current()===owner&&(!work||running===work))fail()}
    finally{if(work&&work===running){running=null;work.end()}}
  }
  section.addEventListener('toggle',explore);
  chooser.addEventListener('change',draw);
  on('meter-retry',explore);
  return {clear};
}
