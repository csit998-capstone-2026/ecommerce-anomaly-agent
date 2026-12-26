import {fileText} from './input-format.js';
import { dailyCsvScopes,previewDailyCsv } from './daily-csv.js';

const $=id=>document.getElementById('csv-'+id);
const periods=['baseline','anomaly'];
const parts=['start','end'];

// Raw text and available scopes live on this tab, never in run metadata or storage.
export function bindCsvPicker({fileError,metrics,onEdit,notify}){
  const field=$('file'),pick=$('scope'),filter=$('scope-filter'),summary=$('preview');
  let pending=null,revision=0,file=null,text='',groups=[],selection,suggestion,problem;
  let rangeFromFile=false;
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
  function fillList(){
    const query=filter.value.trim().toLowerCase();
    let matches=0;
    const options=[new Option('选择门店和商品…','')];
    groups.forEach(({storeId,skuId,rows},index)=>{
      if(query&&![storeId,skuId].some(s=>s?.toLowerCase().includes(query)))return;
      matches++;
      if(matches>100)return;
      const label=[storeId&&'门店 '+storeId,skuId&&'商品 '+skuId,rows+' 行'].filter(Boolean).join(' · ');
      options.push(new Option(label,String(index)));
    });
    pick.replaceChildren(...options);
    pick.value='';
    $('scope-note').textContent=!matches?'没有匹配的门店或商品，请修改搜索词。':
      (matches>100?'匹配 '+matches+' 组，显示前 100 组，请缩小搜索范围。':'共匹配 '+matches+' 组。')+
      '仅提交选中商品的指标，标识列由报表填入。';
  }
  async function inspect(input,version){
    resetSelection(groups.length>1&&!!selection);
    file=input;text='';groups=[];problem=undefined;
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
      groups=dailyCsvScopes(raw);
      text=raw;
      if(groups.length===1){preview(groups[0]);return;}
      $('scope-box').hidden=false;
      $('scope-search').hidden=filter.disabled=groups.length<=12;
      pick.disabled=false;
      pick.required=true;
      fillList();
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
  $('last14').addEventListener('click',()=>{
    if(!suggestion||file!==field.files[0])return;
    for(const p of periods)for(const part of parts)$(p+'-'+part).value=suggestion[p+'Window'][part];
    rangeFromFile=true;
    $('subset').checked=suggestion.excluded>0;
    onEdit();
    notify('已填入两个连续的 7 天时段。请确认门店、商品和来源信息后预检。');
  });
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
