import {fileText} from './input-format.js';
import { csvPriorities,previewDailyCsv } from './daily-csv.js';

const $=id=>document.getElementById('csv-'+id);
const periods=['baseline','anomaly'];
const parts=['start','end'];

// Raw text and available scopes live on this tab, never in run metadata or storage.
export function bindCsvPicker({fileError,metrics,onEdit,notify}){
  const field=$('file'),pick=$('scope'),filter=$('scope-filter'),summary=$('preview');
  let pending=null,revision=0,file=null,text='',groups=[],selection,suggestion,problem;
  let rangeFromFile=false;
  const priority=$('priority');
  function markCurrentRange(){
    const sameRange=suggestion&&periods.every(p=>parts.every(part=>
      $(p+'-'+part).value===suggestion[p+'Window'][part]));
    for(const btn of priority.querySelectorAll('button')){
      const matches=sameRange&&groups[Number(btn.dataset.index)]===selection;
      btn.setAttribute('aria-pressed',String(Boolean(matches)));
    }
  }
  for(const p of periods)for(const part of parts)$(p+'-'+part).addEventListener('input',markCurrentRange);
  function resetSelection(clearRange){
    for(const name of ['store-id','sku-id']){
      const input=$(name);
      if(input.readOnly)input.value='';
      input.readOnly=false;
    }
    if(clearRange||rangeFromFile){
      for(const p of periods)for(const part of parts)$(p+'-'+part).value='';
    }
    rangeFromFile=false;
    priority.querySelectorAll('button').forEach(btn=>btn.setAttribute('aria-pressed','false'));
    selection=suggestion=undefined;
    for(const id of ['partial-choice','subset-choice'])document.getElementById(id).hidden=true;
    $('last14').hidden=true;
    for(const name of ['partial','subset'])$(name).checked=false;
    summary.className='';
  }
  function bindIdentity(name,value){
    if(value===undefined)return;
    $(name).value=value;
    $(name).readOnly=true;
  }
  function preview(scope){
    selection=scope;
    bindIdentity('store-id',scope.storeId);
    bindIdentity('sku-id',scope.skuId);
    try {
      const data=previewDailyCsv(text,scope);
      const {missingMetrics,emptyCells,gaps}=data;
      const notes=[data.start+' 至 '+data.end+' · '+data.days+' 天记录'];
      if(data.storeId)notes.push('门店 '+data.storeId);
      if(data.skuId)notes.push('商品 '+data.skuId);
      if(groups.length>1)notes.push('已排除其他 '+(groups.length-1)+' 组');
      if(gaps)notes.push('缺报 '+gaps+' 天');
      if(emptyCells)notes.push('空值 '+emptyCells+' 个');
      if(missingMetrics.length)notes.push('缺少 '+missingMetrics.length+' 项指标（'+missingMetrics.map(m=>metrics[m]).join('、')+'）');
      suggestion=data.suggestion;
      if(suggestion?.excluded)notes.push('选择最近两周将排除较早的 '+suggestion.excluded+' 天');
      summary.textContent=notes.join(' · ');
      summary.className=(gaps||emptyCells||missingMetrics.length)?'warning':'';
      document.getElementById('partial-choice').hidden=!missingMetrics.length;
      document.getElementById('subset-choice').hidden=false;
      if(suggestion){
        $('last14').hidden=false;
        $('last14').textContent='比较最近两周（'+suggestion.baselineWindow.start.slice(5)+' 至 '+suggestion.anomalyWindow.end.slice(5)+'）';
      }
    } catch(error){
      summary.className='error';
      summary.textContent=error.message;
    }
  }
  function waiting(){
    summary.textContent='报表包含 '+groups.length+' 组记录。请先选择本次诊断的商品，其他组将保留在浏览器中。';
  }
  function showPriorities(data,version){
    const {candidates,excluded,comparable,total,start,end}=data;
    priority.hidden=false;
    const append=(parent,tag,label)=>{
      const child=document.createElement(tag);
      if(label!==undefined)child.textContent=label;
      parent.append(child);
      return child;
    };
    append(priority,'summary',total+' 组商品 · '+comparable+' 组可比 · '+candidates.length+' 组降幅达到 10%');
    append(priority,'p',end?start+' 至 '+end+'。按连续两个 7 天的少售件数排列，最多列出 3 组。仅用原表筛选，尚未预检。':
      '没有可筛选的完整经营日，请先核对各组数据。');
    const skip=[['缺报',excluded.gaps],['未更新至末日',excluded.earlier],['对照期零成交',excluded.zero],['格式或数值问题',excluded.invalid]]
      .filter(([,n])=>n).map(([what,n])=>what+' '+n+' 组');
    if(skip.length)append(priority,'p','未纳入 · '+skip.join('，')+'。可从上方列表单独核对。');
    if(!candidates.length)return;
    const list=append(priority,'ol');
    for(const {storeId,skuId,before,after,delta,index} of candidates.slice(0,3)){
      const li=append(list,'li'),info=append(li,'div');
      const title=[storeId,skuId].filter(Boolean).join(' / ');
      append(info,'strong',title);
      const rounded=(delta/before*100).toFixed(1);
      const percent=after>0&&rounded==='100.0'?'超过 99.9':rounded;
      append(info,'span',before+' → '+after+' 件 · 少售 '+delta+' 件（'+percent+'%）');
      const action=append(li,'button','选用这 14 天');
      action.type='button';
      action.setAttribute('aria-label','选用这 14 天，'+title);
      action.dataset.index=String(index);
      action.setAttribute('aria-pressed','false');
      action.addEventListener('click',()=>{
        if(revision!==version||file!==field.files[0]||!action.isConnected)return;
        filter.value='';
        fillList(index);
        resetSelection(true);
        pick.value=String(index);
        preview(groups[index]);
        if(!suggestion||suggestion.baselineWindow.start!==start||suggestion.anomalyWindow.end!==end){
          onEdit();
          notify('商品或日期已变更，请重新选择。');
          return;
        }
        useRecent();
      });
    }
  }
  function fillList(pinned){
    const query=filter.value.trim().toLowerCase();
    let matches=0;
    const options=[new Option('选择门店和商品…','')];
    groups.forEach(({storeId,skuId,rows},index)=>{
      if(query&&![storeId,skuId].some(s=>s?.toLowerCase().includes(query)))return;
      matches++;
      if(matches>100&&index!==pinned)return;
      if(matches>100)options.pop();
      const label=[storeId&&'门店 '+storeId,skuId&&'商品 '+skuId,rows+' 行'].filter(Boolean).join(' · ');
      options.push(new Option(label,String(index)));
    });
    pick.replaceChildren(...options);
    pick.value='';
    $('scope-note').textContent=!matches?'没有匹配的门店或商品，请修改搜索词。':
      (matches>100?'匹配 '+matches+' 组，列出 100 组，可缩小搜索范围。':'共匹配 '+matches+' 组。')+
      '仅提交选中商品的指标，标识列由报表填入。';
  }
  async function inspect(input,version){
    resetSelection(groups.length>1&&!!selection);
    file=input;text='';groups=[];problem=undefined;
    priority.hidden=true;priority.open=false;priority.replaceChildren();
    $('scope-box').hidden=true;
    pick.required=false;pick.disabled=true;pick.replaceChildren();
    filter.value='';filter.disabled=true;
    $('file-name').textContent=file?.name||'或拖放一份 CSV 到这里，最大 1 MiB';
    $('drop-error').hidden=true;
    $('drop-error').textContent='';
    summary.hidden=!file;
    if(!file)return;
    summary.textContent='正在本地检查报表…';
    try {
      const invalid=fileError(input);
      if(invalid)throw new Error(invalid);
      const raw=await fileText(input);
      if(version!==revision||input!==field.files[0])return;
      const data=csvPriorities(raw);
      groups=data.scopes;
      text=raw;
      if(groups.length===1){preview(groups[0]);return;}
      $('scope-box').hidden=false;
      $('scope-search').hidden=filter.disabled=groups.length<=12;
      pick.disabled=false;
      pick.required=true;
      fillList();
      showPriorities(data,version);
      waiting();
    } catch(error){
      if(version!==revision||input!==field.files[0])return;
      problem=error.message||'文件读取失败，请重新选择 CSV。';
      summary.className='error';summary.textContent=problem;
    }
  }
  field.addEventListener('change',()=>{pending=inspect(field.files[0],++revision);});
  pick.addEventListener('change',()=>{
    resetSelection(!!selection);
    if(pick.value===''){waiting();return;}
    preview(groups[Number(pick.value)]);
  });
  filter.addEventListener('input',()=>{resetSelection(!!selection);fillList();waiting();});
  filter.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();pick.focus();}});
  function useRecent(){
    if(!suggestion||file!==field.files[0])return;
    for(const p of periods)for(const part of parts)$(p+'-'+part).value=suggestion[p+'Window'][part];
    markCurrentRange();
    rangeFromFile=true;
    $('subset').checked=suggestion.excluded>0;
    onEdit();
    notify('已填入两个连续的 7 天时段。请确认门店、商品和来源信息后预检。');
  }
  $('last14').addEventListener('click',useRecent);
  return async expected=>{
    await pending;
    if(expected!==file||file!==field.files[0])throw new Error('报表已切换，请重新确认。');
    if(problem)throw new Error(problem);
    if(!selection||groups.length>1&&(pick.value===''||groups[Number(pick.value)]!==selection)){
      throw new Error('请选择要诊断的门店和商品。');
    }
    return {csvText:text,scope:selection};
  };
}
