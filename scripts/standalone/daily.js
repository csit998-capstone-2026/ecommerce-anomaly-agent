function mountDaily({current,selected,controls,fields,channel,download,stock,artifact,command,invalidate}){
  const input=byId('daily-file'),button=byId('preview-update');
  const badge=byId('daily-status');
  let plan,work,proposal;
  const filled=new Map();
  const values=()=>controls().map(x=>x.value);
  const example=()=>!!plan&&selected()?.synthetic===true&&selected().inputVersion===stock.version;
  const applied=()=>controls().filter(x=>filled.has(x));
  function status(s='',warn=false){
    badge.classList.toggle('warn',warn);badge.textContent=s;
  }
  function revoke(){
    const prior=work;work=null;prior?.end();
    proposal=null;button.disabled=false;
    show('daily-result',false);show('daily-transfer',false);
    for(const id of ['daily-table','daily-summary'])byId(id).replaceChildren();
    status();
  }
  function describe(){
    const count=applied().length;
    write('daily-badge',count?'已带入 '+count+' 项。可逐项修改，确认后才重新诊断。':'');
    show('daily-filled',filled.size>0);
    if(!count&&filled.size)write('daily-badge','所带入的数值均已编辑。可撤销尚未改动的示例来源和时间。');
    for(const node of controls())node.closest('label').classList.toggle('from-daily',filled.has(node));
  }
  function clear(){
    plan=null;input.value='';revoke();filled.clear();describe();
    for(const id of ['daily-area','daily-demo','daily-export'])show(id,false);
  }
  function begin(p){
    clear();plan=p;show('daily-area',true);
    show('daily-demo',example());show('daily-export',example());
  }
  function changed(node){
    const hadProposal=!!(proposal||work);
    revoke();filled.delete(node);describe();
    if(hadProposal)status('表单已改变。需要批量带入时请重新选择核实表。');
  }
  function failure(reason){
    revoke();status(reason?.message||'本次核对未完成。原表单仍在，可以重新选择核实表。',true);
    badge.focus();
  }
  function draw(result,draft,demo){
    const {stats:s,selected:rows,zero,conflicts,count}=result;
    const numbers=['days','other','outside','skipped','extra','kept','empty','equal','later'];
    const integer=x=>Number.isSafeInteger(x)&&x>=0;
    if(!numbers.every(k=>integer(s[k]))||!integer(count)||!integer(zero)||
      !Array.isArray(rows)||rows.length>plan.slots.length||!Array.isArray(conflicts)||conflicts.length!==Math.min(5,count)||
      count&&rows.length||zero!==rows.filter(x=>x.value==='0').length||
      !rows.every((x,i)=>integer(x.position)&&plan.slots[x.position]&&(!i||rows[i-1].position<x.position)&&
        !draft[x.position].trim()&&Number.isSafeInteger(x.line)&&x.line>=2&&typeof x.value==='string'&&
        x.value.length<=128&&/^\d+(?:\.\d+)?$/.test(x.value)))throw Error('未通过本次核对，表单未改动。');
    const pane=byId('daily-summary');
    const details=[['天在范围内',s.days],['项和原表相同',s.equal],['项保留手填',s.kept],['个空值跳过',s.empty],
      ['项留待下一轮',s.later],['行其他商品',s.other],['行时段外',s.outside],['列未读取',s.skipped],['列未识别',s.extra]];
    pane.replaceChildren(el('p',details.filter(([,n])=>n).map(([label,n])=>n+' '+label).join(' · '),'muted'));
    show('daily-result',true);
    if(count){
      status('有 '+count+' 项冲突，整批未带入。请回到原表核实。',true);
      const why={draft:'与当前填值不同',existing:'与可信记录不同',sources:'原记录有多个值'};
      for(const x of conflicts)pane.append(el('p','第 '+x.line+' 行 · '+x.date+' '+names[x.metric]+' · '+why[x.kind]));
    }else if(!rows.length){
      status('当前清单没有可以新增的值。请核对日期和指标。');
    }else if(filled.size){
      status('上一张核实表仍有自动带入的内容。请先撤销带入或确认上一批，避免混用来源。',true);
    }else{
      status(demo?'合成练习 · 采用示例时一同带入来源和时间。':'以下项目尚未写入。请确认它们来自同一份核实表。');
      pane.prepend(el('strong','可带入 '+rows.length+' 项，含 '+zero+' 个明确的零'));
      const cells=rows.map(x=>{
        const slot=plan.slots[x.position];
        const label=slot.metric==='promotion_active'?(x.value==='1'?'有':'无'):x.value+units[slot.metric];
        return [String(x.line),dateLabel(slot.observedDate),names[slot.metric],label];
      });
      byId('daily-table').replaceChildren(grid(['行号','日期','指标','核实值'],cells));
      byId('daily-table').scrollTop=0;
      proposal={rows,draft,demo};button.disabled=true;
      show('daily-transfer',true);
    }
    badge.focus();
  }
  async function check(file,demo=false){
    if(!plan||!file||demo&&!example())return;
    const report=selected(),owner=current(),draft=values(),slots=plan.slots;
    invalidate();revoke();
    if(demo&&Object.values(fields).some(id=>byId(id).value.trim())){
      status('已填写来源或时间。使用合成练习前请清空这三项，或继续核对自己的报表。',true);
      badge.focus();return;
    }
    button.disabled=true;status('正在核对店铺、商品和营业日…');
    let task;
    try{
      task=channel({daily:true,alive:w=>w===work,progress:()=>{},fail:failure});
      work=task;
      const saved=await artifact();
      if(task!==work||owner!==current())return;
      const out=await task.send(command({type:'sheet',report:saved,sheet:file,slots,draft}));
      if(task!==work||owner!==current()||report!==selected())return;
      if(out.runId!==report.runId||out.inputVersion!==report.inputVersion||
        JSON.stringify(draft)!==JSON.stringify(values()))throw Error('报告或表单已变化，请重新核对。');
      task.end();work=null;button.disabled=false;
      try{draw(out.result,draft,demo)}catch(e){failure(e)}
    }catch(e){if(owner===current()&&(!task||work===task))failure(e)}
  }
  function fill(node,value){
    if(node.value.trim())return;
    node.value=value;filled.set(node,value);
  }
  const local=iso=>{
    const d=new Date(iso);
    return new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
  };
  on('daily-transfer',()=>{
    if(!proposal||!plan)return;
    const {rows,draft,demo}=proposal;
    if(JSON.stringify(draft)!==JSON.stringify(values())||demo&&!example()){
      failure(Error('表单已变化，请重新核对。'));return;
    }
    const nodes=controls();
    invalidate();revoke();
    for(const row of rows)fill(nodes[row.position],row.value);
    if(demo){
      fill(byId(fields.source),stock.origin.source);
      fill(byId(fields.updated),local(stock.origin.sourceUpdatedAt));
      fill(byId(fields.fetched),local(stock.origin.fetchedAt));
    }
    describe();byId('daily-to-source').focus();
  });
  on('daily-dismiss',()=>{revoke();byId('daily-choose').focus()});
  on('daily-undo',()=>{
    invalidate();revoke();
    for(const [node,value] of filled)if(node.value===value)node.value='';
    filled.clear();describe();status('已撤销尚未修改的带入内容，保留手动填写。');
    byId('daily-choose').focus();
  });
  on('daily-to-source',()=>byId(fields.source).focus());
  on('daily-choose',()=>input.click());
  input.addEventListener('change',()=>{
    const file=input.files?.[0];input.value='';if(file)void check(file);
  });
  on('daily-demo',()=>{if(example())void check(new Blob([stock.csv]),true)});
  on('daily-export',()=>{if(example())download('六天库存-核实日报-合成.csv','\uFEFF'+stock.csv,'text/csv;charset=utf-8')});
  return {begin,clear,changed,blocked:()=>!!(work||proposal)};
}
