function deltaLine(p,r){
  const before=p.changeRatio,now=r.summary.changeRatio;
  if(before===null&&now===null)return '两版都无法计算销量降幅。';
  if(before===now)return '两版日均销量变化均为 '+percent(now)+'。';
  const label=n=>n===null?'不可比':percent(n);
  return '日均销量变化从'+label(before)+'变为'+label(now)+'。';
}
function aboutChange(text,r){
  if(!r.delta||text.length>2000||
    !/补查后|补充后|上版|上(?:一)?次|两版|复核(?:前后|后|结果)|revision|previous report/i.test(text.normalize('NFKC')))return;
  const {previous:p,changes,remaining,conflicts}=r.delta;
  const items=changes.slice(0,3).map(x=>x.observedDate+' 的'+names[x.metric]).join('、');
  const same=p.outcome===r.outcome&&p.lead===r.lead&&p.later===r.later;
  const note=same?'前后排查方向相同，均为「'+titleOf(r)+'」。':
    '上版为「'+titleOf(p)+'」，这次为「'+titleOf(r)+'」。';
  const left=remaining?'本次已读指标还有 '+remaining+' 项可补。':'本次已读指标没有其他可补项。';
  const conflict=conflicts?'另有 '+conflicts+' 项冲突，请回到原表核实。':'';
  return {answer:'这次补查了 '+items+(changes.length>3?' 等':'')+'，共 '+changes.length+' 项。'+
    note+deltaLine(p,r)+left+conflict,referenceIds:[],suggestions:['主要证据有哪些？','有没有反对证据？','还缺哪些数据？']};
}
function mountPairs({current,selected,channel,command,download}){
  const button=byId('save-pair');
  const status=text=>write('pair-status',text);
  let saving;
  function clear(){
    const old=saving;saving=null;old?.end();status('');button.disabled=false;
  }
  function fail(){
    clear();status('两版资料未能完整核对。仍可分别下载原件和报告。');
  }
  on('save-pair',async()=>{
    const parent=current(),r=selected(),prior=r?.delta?.previous;
    if(!prior||!parent||saving)return;
    let work;
    try{
      button.disabled=true;status('正在核对前后原件、报告和补查记录…');
      work=channel({pair:true,alive:w=>w===saving,progress:()=>{},fail});
      saving=work;
      const files={};
      for(const which of ['previous-input','previous-report','input','report']){
        files[which]=new Blob([await parent.send(command({type:'export',which}))]);
        if(parent!==current()||work!==saving)return;
      }
      const ticket=command({type:'pack',files,parentRunId:prior.runId,parentVersion:prior.inputVersion});
      const result=await work.send(ticket);
      if(parent!==current()||r!==selected()||work!==saving)return;
      for(const k of ['parentRunId','parentVersion','runId','inputVersion'])if(result[k]!==ticket[k])throw Error();
      if(!(result.file instanceof Blob)||result.file.size<=0||result.file.size>35*1048576)throw Error();
      download('商流-两版对照-'+r.runId.slice(4,12)+'.json',result.file);
      status('已请求下载。下次从首页「打开两版对照」继续。');
    }catch{if(parent===current()&&(!work||work===saving))fail()}
    finally{if(work&&work===saving){saving=null;work.end();button.disabled=false}}
  });
  return {clear};
}
