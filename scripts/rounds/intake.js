import {scanStore,compareRound} from './screen.js';

export function chooseRows(scan,selected,method){
  const ids=new Set(selected);
  if(!Array.isArray(selected)||selected.length<1||ids.size!==selected.length||ids.size>5)
    throw Error('请勾选 1 至 5 个不同商品。');
  const chosen=scan.candidates.filter(p=>ids.has(p.skuId));
  if(chosen.length!==ids.size||!['volume','stable'].includes(method))throw Error('选项与当前清单不一致。');
  return method==='stable'?chosen.sort(compareRound):chosen;
}
export function chosenTotals(scan,ids){
  const add=rows=>rows.reduce((v,row)=>v+BigInt(row.delta),0n);
  const n=ids.length,selected=n?add(chooseRows(scan,ids,'volume')):0n;
  const best=add(scan.candidates.slice(0,n));
  return {n,selected,best,missed:best-selected};
}
export function checkSources(scan,source,intake){
  const sourceName=source?.source?.trim();
  if(!sourceName||sourceName.length>128||/[\x00-\x1f\x7f]/.test(sourceName))throw Error('请填写 1 至 128 个字符的数据来源。');
  const {declared,partial}=source;
  if(!['','true','false'].includes(declared))throw Error('请核对来源声明。');
  if(scan.missing.length&&partial!==true)throw Error('该文件缺列。请补齐，或确认允许部分指标诊断。');
  const sourceUpdatedAt=intake.localInputToIso(source.updated,'来源更新时间');
  const fetchedAt=intake.localInputToIso(source.fetched,'报表导出时间');
  if(Date.parse(fetchedAt)<Date.parse(sourceUpdatedAt))throw Error('导出时间不能早于来源更新。');
  if(Date.parse(sourceUpdatedAt)<Date.parse(scan.end))throw Error('来源时间早于末日记录，请确认数据更新至 '+scan.end+' 后再预检。');
  return {sourceName,sourceUpdatedAt,fetchedAt,synthetic:declared===''?undefined:declared==='true',allowMissingMetrics:partial===true};
}

async function confirmPreflight(dataset,check,tools){
  const requireMatch=ok=>{if(!ok)throw Error('预检内容与这件商品的日报不一致，请重新预检。')};
  const keys=Object.keys(tools.csv.METRIC_UNITS);
  requireMatch(await tools.intake.preflightMatches(dataset,check)&&
    Array.isArray(check.metrics)&&check.metrics.length===keys.length&&check.conflicts?.count===0&&
    ['ready','limited','review'].includes(check.readiness?.level));
  const gaps=[];
  for(const k of keys){
    const metric=check.metrics.find(m=>m?.metric===k);
    const all=dataset.observations.filter(row=>row.metric===k);
    const missing=all.filter(row=>row.status==='missing');
    requireMatch(metric&&metric.valid===14-missing.length&&metric.missing===missing.length&&
      metric.stale===0&&metric.error===0);
    for(const w of ['baseline','anomaly']){
      const period=metric[w],window=dataset.diagnosisCase[w+'Window'];
      const count=missing.filter(row=>row.observedDate>=window.start&&row.observedDate<=window.end).length;
      requireMatch(period?.totalDays===7&&period.usableDays===7-count&&period.validDays===7-count&&
        period.invalidDays===count&&period.conflictDays===0&&period.absentDays===0);
    }
    if(missing.length)gaps.push(k);
  }
  requireMatch(!gaps.includes('units_sold')&&(check.readiness.level==='ready')===(gaps.length===0));
  return gaps;
}

export async function prepareRound({text,scan,source,selected,method},tools,progress=()=>{}){
  const {csv,intake,request}=tools;
  const current=scanStore(text,csv);
  if(JSON.stringify(scan)!==JSON.stringify(current))throw Error('文件与排查清单不一致，请重新选择。');
  const origin=checkSources(current,source,intake);
  const entries=chooseRows(current,selected,method);
  const results=new Array(entries.length);
  let next=0,done=0;
  async function work(){
    while(next<entries.length){
      const index=next++;
      const {storeId,skuId,before,after,delta}=entries[index];
      const base={storeId,skuId,before,after,delta};
      const scope={storeId,skuId};
      let requesting=false;
      try{
        const caseId=await csv.dailyCaseId(text,storeId,skuId,scope,current.windows);
        const data=csv.buildDatasetFromDailyCsv({csvText:text,scope,...scope,...current.windows,
          ...origin,caseId,selectedDatesOnly:true,provenance:origin.sourceName});
        const body=JSON.stringify(data);
        if(new TextEncoder().encode(body).length>1024*1024)throw Error('单品数据展开后超过 1 MiB，请简化标识。');
        requesting=true;
        const check=await request('/api/datasets/validate',{method:'POST',headers:{'Content-Type':'application/json'},body});
        requesting=false;
        const gaps=await confirmPreflight(data,check,tools);
        results[index]={...base,phase:'ready',body,version:check.inputVersion,gaps};
      }catch(error){
        const reason=requesting?'未完成预检，请检查本机服务或单品数据。':'预检未通过，请单独核对商品记录。';
        results[index]={...base,phase:'blocked',reason};
      }
      progress(++done,entries.length);
    }
  }
  await Promise.all([work(),work()]);
  return results;
}
