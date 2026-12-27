// Each stage comes from a new ranking on that prefix of the read log.
// Keep the context and final accounting out of earlier judgements.
function mountWalk(panel,makeSession,labels){
  const id=k=>panel.querySelector('#walk-'+k);
  const node=(tag,text=null,cls='')=>{
    const n=document.createElement(tag);
    if(text!==null)n.textContent=text;
    if(cls)n.className=cls;
    return n;
  };
  const small=text=>node('p',text,'walk-label');
  const key=(n,k)=>{n.id='walk-'+k;return n};
  const when=(idPart,fn)=>id(idPart).addEventListener('click',fn);
  const signed=(n,places=4)=>{
    if(!n)return '0';
    const rounded=Number(Math.abs(n).toFixed(places));
    return (n>0?'+':'−')+(rounded?rounded:Math.abs(n).toExponential(2));
  };
  const shown=n=>{
    const rounded=Number(n.toFixed(6));
    return rounded||!n?String(rounded):n.toExponential(2);
  };
  const move=target=>{
    target.focus({preventScroll:true});
    target.scrollIntoView({behavior:'instant',block:'nearest'});
    if(target.getBoundingClientRect().top<130)target.scrollIntoView({behavior:'instant',block:'center'});
  };
  const wording=text=>text.replaceAll('；','。');
  function equation(c){
    let approximate=false,sum=0;
    const parts=c.facts.map(({delta},i)=>{
      const units=Math.round(delta*1e6);
      if(units/1e6!==delta)approximate=true;
      sum+=units;
      const sign=delta<0?(i?' − ':'−'):i?' + ':'';
      return sign+shown(Math.abs(delta));
    });
    return parts.join('')+(approximate||sum!==Math.round(c.total*1e6)?' ≈ ':' = ')+String(c.total).replace('-','−');
  }
  function fact(item){
    const li=node('li'),tag=item.sign===1?'支持':'反证';
    const role=node('b',tag+' '+signed(item.delta,6));
    role.className=item.sign===1?'walk-pos':'walk-neg';
    li.append(role,node('span',wording(item.note)));
    const info=small(''),meta=small('涉及 '+item.count+' 条记录');
    for(const [name,date] of [['起跌',item.onset],['事件',item.day]])if(date){
      const term=node('time',name+' '+date);
      term.dateTime=date;info.append(term);
    }
    if(item.inContext)meta.append(' · '+({summary:'问答用摘要',full:'问答用全文',omitted:'问答未选入'})[item.inContext]);
    if(info.childNodes.length)li.append(info);
    li.append(meta,small('强度 '+shown(item.strength)+' × 质量 '+shown(item.quality)+' × 时序 '+shown(item.time)));
    return li;
  }
  function candidate(c){
    const details=node('details'),head=key(node('summary'),c.cause);
    const delta=c.change===null?'—':!c.change?'不变':signed(c.change);
    const tally=node('span',String(c.score).replace('-','−'));
    tally.setAttribute('aria-label','排序分 '+String(c.score));
    const change=node('span',delta);
    change.setAttribute('aria-label',c.change===null?'初判':'与上轮相比 '+delta);
    const name=node('span',labels[c.cause]),supports=c.facts.filter(f=>f.sign>0).length;
    const subtitle=c.facts.length?'支持 '+supports+' · 反证 '+(c.facts.length-supports):'暂无证据';
    name.append(node('small',subtitle));
    head.append(name,tally,change);details.append(head);
    if(!c.facts.length)details.append(small('当前还没有可计分的依据，不能据此排除该原因。'));
    else{
      const list=node('ul');list.append(...c.facts.map(fact));
      const line=c.limited?'销量下降条件未满足，排序分取 0。':'按原始精度相加，最后保留至多四位小数。单项显示至多六位小数。';
      details.append(list,node('b',equation(c),'walk-equation'),small(line));
    }
    if(c.missing.length)details.append(small('本候选仍缺可用的'+c.missing.map(k=>labels[k]).join('、')+'记录。'));
    return details;
  }
  function readDetails(stage,index){
    const box=key(node('details'),'reads');
    box.append(key(node('summary','查看读取依据与条数'),'read-toggle'));
    if(index===0)box.append(small('销量和访客可以同时启动。两项都返回后才排序，然后核验判断。'));
    else box.append(small('上一轮提出补查，本轮读取后重新排序和核验。'));
    for(const r of stage.reads){
      const title=(r.repeat?'复查':'读取')+labels[r.metric]+' · '+r.count+' 条';
      let quality=r.count?'有效零值 '+r.zero+' 条':'没有返回记录，不能填成零';
      if(r.stale)quality+='，过期 '+r.stale+' 条';
      if(r.missing)quality+='，缺报 '+r.missing+' 条';
      if(r.failed)quality+='，异常 '+r.failed+' 条';
      box.append(node('b',title),small(quality+'。索引成本估计 '+r.quote+'。'));
      if(r.repeat)box.append(small('这次返回替换同一指标的上一批，保留其他指标。'));
    }
    box.append(small('按当前任务核对指标权限、数据源和前置条件。索引成本按 1 加本指标行数估计，与耗时和费用无关。'),
      small('本轮合并后保留 '+stage.retained+' 条。未触发局部修复。'));
    return box;
  }
  function contextView(r,last){
    const box=key(node('div'),'context');
    box.hidden=!last;
    if(last){
      const x=r.context;
      box.append(node('b','问答证据 · '+x.charge+' / '+x.limit+' Token'),
        small(x.full+' 份全文，'+x.short+' 份摘要，省略 '+x.omitted+' 项。'+
          (x.account==='heuristic'?'按内容估算。':'沿用已报正文计数，未重新分词。')));
    }
    return box;
  }
  let task,result,index=0;
  function display(i,jump=true){
    if(!result?.rounds[i])return;
    index=i;
    const cur=result.rounds[i],n=result.rounds.length,last=i===n-1;
    for(const [k,b] of [...id('steps').children].entries())b.setAttribute('aria-pressed',String(i===k));
    const first=cur.reads[0],recheck=first.repeat?'复查':'补查';
    const name=i===0?'初判 · 销量和访客':recheck+labels[first.metric];
    const title=key(node('h4',name),'title');
    title.tabIndex=-1;
    const decision=cur.next?'下一步核对'+labels[cur.next]:
      cur.lead?'优先核对'+labels[cur.lead]+(cur.later?'，再看'+labels[cur.later]:''):
      ({incomparable:'销量暂不可比',normal:'未触发异常排查',joint:'多项指标同步变化'})[result.outcome]||'暂不归因';
    const brief=key(node('div'),'why');
    brief.append(node('strong',decision),node('p',wording(cur.reason)));
    const titleRow=node('div',null,'walk-kicker');
    titleRow.append(title,node('span',String(i+1)+' / '+n+' 轮'));
    const box=key(node('div'),'candidates');
    if(cur.candidates.length){
      const head=node('div',null,'walk-header');
      head.append(node('span','候选原因'),node('span','排序分'),node('span','较上轮'));
      box.append(head,...cur.candidates.map(candidate),small('点开一项查看依据。支持加分，反证减分。分数不表示概率。'));
    }
    const block=id('stage');
    block.replaceChildren(titleRow,brief,readDetails(cur,i),box,contextView(result,last));
    id('back').hidden=!i;
    const next=id('forward');
    next.hidden=last;
    next.textContent=last?'':'下一轮 · '+labels[cur.next]+' →';
    const t=result.totals;
    id('total').hidden=!last;
    id('total').textContent=last?'全程读取 '+t.reads+' 次，共返回 '+t.rows+' 条，最终保留 '+t.retained+' 条。':'';
    if(jump)move(title);
  }
  function showSteps(data){
    result=data;
    const steps=id('steps');
    steps.replaceChildren(...data.rounds.map((s,i)=>{
      const b=key(node('button',(i+1)+' '+(i?labels[s.reads[0].metric]:'初判')),'step-'+(i+1));
      b.type='button';b.setAttribute('aria-controls','walk-stage');
      b.addEventListener('click',()=>display(i,false));
      return b;
    }));
    steps.hidden=data.rounds.length===1;
    id('view').hidden=false;
    display(0,false);
  }
  function clear(){
    const old=task;task=null;old?.end();
    result=null;index=0;
    for(const k of ['steps','stage','total','status'])id(k).replaceChildren();
    for(const k of ['view','retry','stop'])id(k).hidden=true;
  }
  function close(){clear();panel.open=false}
  function failure(){
    const follow=panel.getRootNode().activeElement===id('stop');
    clear();id('retry').hidden=false;
    id('status').textContent='现有记录不足以复算，或读取已中断。请核对是否为当前版本的标准报告，仍可查看原报告。';
    if(follow)move(id('retry'));
  }
  async function run(){
    if(task||result||!panel.open)return;
    const focus=panel.getRootNode().activeElement;
    const follow=focus===id('toggle')||focus===id('retry');
    id('retry').hidden=true;id('stop').hidden=false;
    id('status').textContent='正在核对每一轮的已读记录…';
    if(follow)move(id('stop'));
    let active;
    try{
      active=makeSession({walk:true,progress:()=>{},alive:token=>!!active&&active===task&&token===task.wire,fail:failure});
      task=active;
      const data=await active.read();
      if(task!==active)return;
      if(!active.current()||!panel.open)return close();
      if(data.runId!==active.id||data.inputVersion!==active.version||data.outcome!==active.outcome||
        !(data.rounds?.length>=1&&data.rounds.length<=5))throw Error();
      const reveal=panel.getRootNode().activeElement===id('stop');
      showSteps(data);id('status').textContent='';id('stop').hidden=true;
      if(reveal)move(id('title'));
    }catch{if(!active||task===active)failure()}
    finally{if(task===active){task=null;active?.end()}}
  }
  when('stop',()=>{clear();id('status').textContent='已停止。';id('retry').hidden=false;move(id('retry'))});
  when('forward',()=>display(index+1));
  when('back',()=>display(index-1));
  when('retry',()=>void run());
  when('toggle',()=>{if(panel.open)clear()});
  panel.addEventListener('toggle',()=>{if(panel.open)void run();else clear()});
  return {close};
}
