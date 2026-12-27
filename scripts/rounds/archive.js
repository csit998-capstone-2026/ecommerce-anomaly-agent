// Snapshots contain the original published reports, never an upload or a job.
// The checksum detects accidental damage. It cannot authenticate a merchant.
export function roundFiles({inspectReport,reviewDirection,reviewWeek,csv,intake}){
  const units=csv.METRIC_UNITS,keys=Object.keys(units);
  const schema='commerce.round.v1';
  const limit=3*1024*1024;
  const encoder=new TextEncoder();
  const canon=x=>JSON.stringify(x);
  const valid=ok=>{if(!ok)throw Error('巡检文件不完整或内容不一致。请重新选择保存的 JSON。')};
  const size=n=>{if(!Number.isInteger(n)||n<=0||n>limit)throw Error('请选择不超过 3 MiB 的非空巡检 JSON。')};
  const label=(s,cap=128)=>typeof s==='string'&&s.length<=cap&&!!s.trim()&&!/[\x00-\x1f\x7f]/.test(s);
  function fields(obj,names){
    valid(obj&&typeof obj==='object'&&!Array.isArray(obj));
    const wanted=names.split(' ');
    valid(Object.keys(obj).length===wanted.length&&wanted.every(k=>Object.hasOwn(obj,k)));
  }
  function shape(value,depth=0){
    valid(depth<30);
    if(typeof value==='number')valid(Number.isFinite(value));
    if(value&&typeof value==='object'){
      for(const k of Object.keys(value)){
        valid(!['__proto__','prototype','constructor'].includes(k));
        shape(value[k],depth+1);
      }
    }
  }
  const metric=k=>typeof k==='string'&&Object.hasOwn(units,k);
  const stamp=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
  const day=86400000;
  function rowOf(row){
    fields(row,'report gaps');
    const {report:r,gaps}=row;
    fields(r,'provenance synthetic diagnosisCase observations evidence ranking verification salesSummary queriedMetrics trace context contextBudgetTokens tokenAccounting recommendation repairRounds inputVersion sourceDeclaration outcome figures sensitivity weekdays completion runId');
    fields(r.sourceDeclaration,'synthetic provenance authenticated');
    const d=r.diagnosisCase,s=r.salesSummary,src=r.sourceDeclaration,metrics=r.queriedMetrics;
    fields(d,'caseId schemaVersion storeId skuId baselineWindow anomalyWindow');
    const {storeId:store,skuId:sku,baselineWindow:b,anomalyWindow:a}=d;
    fields(a,'start end');fields(b,'start end');
    valid(/^csv-[a-f0-9]{32}$/.test(d.caseId)&&label(store,256)&&label(sku,256)&&label(r.provenance));
    valid([null,false,true].includes(r.synthetic)&&src.synthetic===r.synthetic&&src.authenticated===false&&
      src.provenance===r.provenance&&label(r.recommendation,2048));
    valid(Date.parse(b.end)===Date.parse(b.start)+6*day&&Date.parse(a.end)===Date.parse(b.start)+13*day&&
      Date.parse(a.start)===Date.parse(b.start)+7*day);
    const list=x=>Array.isArray(x)&&x.length<=6&&new Set(x).size===x.length&&x.every(metric);
    valid(list(metrics)&&metrics[0]==='units_sold'&&list(gaps)&&!gaps.includes('units_sold'));
    valid(Array.isArray(r.observations)&&r.observations.length===14*metrics.length&&
       Array.isArray(r.evidence)&&r.evidence.length<=256&&Array.isArray(r.trace)&&r.trace.length<=500);
    valid(r.trace.every(e=>e&&typeof e==='object')&&
      canon(r.trace.filter(e=>e.kind==='tool_decision'&&e.decision==='execute').map(e=>e.metric))===canon(metrics));
    valid(r.evidence.every(e=>e&&label(e.explanation,2048)&&['supports','contradicts'].includes(e.polarity)&&
      Array.isArray(e.observationIds)&&e.observationIds.length<=84));
    inspectReport(r,reviewDirection);
    const present=new Set(),absences=new Set();
    let updated=null,fetched=null,observedMissing=0;
    for(const o of r.observations){
      fields(o,'schemaVersion observationId caseId storeId skuId observedDate metric value unit source sourceUpdatedAt fetchedAt status');
      const k=o.metric,v=o.value;
      valid(o.schemaVersion===1&&o.observationId===d.caseId+':'+k+':'+o.observedDate&&
        o.unit===units[k]&&o.source===r.provenance+':'+k&&stamp(o.fetchedAt));
      fetched??=o.fetchedAt;
      valid(fetched===o.fetchedAt&&!present.has(o.observationId));
      present.add(o.observationId);
      if(o.status==='missing'){
        valid(v===null&&o.sourceUpdatedAt===null);absences.add(k);observedMissing++;
      }else{
        valid(o.status==='ok'&&Number.isFinite(v)&&v>=0&&(k==='price'||Number.isSafeInteger(v))&&
          (k!=='promotion_active'||v<=1)&&stamp(o.sourceUpdatedAt));
        updated??=o.sourceUpdatedAt;
        valid(updated===o.sourceUpdatedAt&&Date.parse(updated)<=Date.parse(fetched)&&Date.parse(updated)>=Date.parse(a.end));
      }
    }
    valid(updated&&fetched&&metrics.every(k=>gaps.includes(k)===absences.has(k)));
    // inspectReport enforces one known metric and one in-range date per ID.
    // 14 distinct, deterministic IDs for each of M metrics fill the grid.
    const pairs=reviewWeek(r.observations);
    const rows=r.observations.filter(o=>o.metric==='units_sold').sort((x,y)=>x.observedDate.localeCompare(y.observedDate));
    const sum=v=>v.reduce((n,o)=>n+o.value,0);
    const before=sum(rows.slice(0,7)),after=sum(rows.slice(7)),delta=before-after;
    valid(before>0&&BigInt(delta)*10n>=BigInt(before));
    valid(s.gap===null&&s.baselineDays===7&&s.anomalyDays===7&&s.baselineDailyAverage===before/7&&
      s.anomalyDailyAverage===after/7&&Number.isFinite(s.changeRatio)&&Math.abs(s.changeRatio+delta/before)<=1e-12);
    const days=rows.slice(0,7).map((x,i)=>{
      const y=rows[i+7],left=x.value,right=y.value;
      return {before:x.observedDate,after:y.observedDate,left,right,delta:delta-left+right,base:before-left,
        changed:pairs.changes.some(c=>c.before===x.observedDate),largest:pairs.largest.before===x.observedDate};
    });
    const scope={store,baseline:b.start,start:a.start,end:a.end,updated,fetched,synthetic:r.synthetic,source:r.provenance};
    return {scope,sku,report:r,gaps,observedMissing,before,after,delta,pairs,days};
  }
  // A six-metric report contains every original cell. Restore the exact CSV
  // order (date, then metric) before using the public input version protocol.
  async function fullIdentity(row){
    const {report:r,sku,scope}=row;
    if(r.queriedMetrics.length!==keys.length)return false;
    const rows=[...r.observations].sort((a,b)=>a.observedDate.localeCompare(b.observedDate)||
      keys.indexOf(a.metric)-keys.indexOf(b.metric));
    const days=[];
    for(let i=0;i<rows.length;i+=keys.length)days.push([rows[i].observedDate,...rows.slice(i,i+keys.length).map(o=>o.value)]);
    const id='csv-'+(await digest([scope.store,sku,days])).slice(0,32);
    valid(id===r.diagnosisCase.caseId);
    const input={diagnosisCase:r.diagnosisCase,observations:rows,provenance:r.provenance,
      ...(r.synthetic===null?{}:{synthetic:r.synthetic})};
    valid(await intake.browserVersion(input)===r.inputVersion);
    return true;
  }
  async function validate(data){
    fields(data,'schema selected rows');
    valid(data.schema===schema&&Number.isInteger(data.selected)&&data.selected>=1&&data.selected<=5&&
      Array.isArray(data.rows)&&data.rows.length>=1&&data.rows.length<=data.selected);
    shape(data);
    const rows=data.rows.map(rowOf);
    const distinct=fn=>new Set(rows.map(fn)).size===rows.length;
    valid(rows.every(x=>canon(x.scope)===canon(rows[0].scope))&&distinct(x=>x.sku)&&
      distinct(x=>x.report.runId)&&distinct(x=>x.report.inputVersion)&&distinct(x=>x.report.diagnosisCase.caseId));
    for(const row of rows)row.full=await fullIdentity(row);
    return {...rows[0].scope,selected:data.selected,rows,total:rows.reduce((v,x)=>v+BigInt(x.delta),0n)};
  }
  async function digest(data){
    const buffer=encoder.encode(canon(data));
    size(buffer.length);
    if(!globalThis.crypto?.subtle)throw Error('此环境无法校验文件。请用本机工作台或本地离线阅读器。');
    const bytes=await crypto.subtle.digest('SHA-256',buffer);
    return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
  }
  async function encode(snapshot){
    fields(snapshot,'selected rows');
    const data={schema,...structuredClone(snapshot)};
    await validate(data);
    const checksum=await digest(data);
    const text=canon({data,sha256:checksum})+'\n';
    size(encoder.encode(text).length);
    return {text,checksum};
  }
  async function decode(text){
    valid(typeof text==='string');size(text.length);size(encoder.encode(text).length);
    let file;
    try{file=JSON.parse(text);shape(file)}catch{valid(false)}
    fields(file,'data sha256');
    valid(typeof file.sha256==='string'&&/^[0-9a-f]{64}$/.test(file.sha256)&&text===canon(file)+'\n');
    valid(await digest(file.data)===file.sha256);
    return {...await validate(file.data),checksum:file.sha256};
  }
  async function read(file){
    size(file?.size);
    let text;
    try{
      const bytes=await file.arrayBuffer();
      valid(bytes.byteLength===file.size);
      text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    }catch{valid(false)}
    return decode(text);
  }
  async function inspectSheet(doc,file){
    if(!Number.isSafeInteger(file?.size)||file.size<=0||file.size>1024*1024)throw Error('原表应为不超过 1 MiB 的 CSV。');
    let text;
    try{
      const bytes=await file.arrayBuffer();
      valid(bytes.byteLength===file.size);
      text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    }catch{throw Error('请检查 CSV 的 UTF-8 编码。')}
    const states=[];
    const unavailable=()=>states.push({status:'unavailable',cells:[],gaps:[]});
    for(const {report:r,scope,gaps} of doc.rows){
      const {skuId,storeId,baselineWindow,anomalyWindow}=r.diagnosisCase;
      const range={baselineWindow,anomalyWindow},pair={skuId,storeId};
      let input;
      try{
        const caseId=await csv.dailyCaseId(text,storeId,skuId,pair,range);
        input=csv.buildDatasetFromDailyCsv({csvText:text,...pair,...range,caseId,scope:pair,selectedDatesOnly:true,
          provenance:r.provenance,sourceName:r.provenance,sourceUpdatedAt:scope.updated,fetchedAt:scope.fetched,
          allowMissingMetrics:true,synthetic:r.synthetic??undefined});
        if(input.observations.length!==14*keys.length){unavailable();continue}
      }catch{unavailable();continue}
      // Case IDs depend on the whole product. A single price change will
      // regenerate all IDs. Align comparable cells by date and metric first.
      const slot=o=>o.observedDate+'/'+o.metric;
      const byDay=new Map(input.observations.map(o=>[slot(o),o]));
      const changed=keys.filter(k=>gaps.includes(k)!==input.observations.some(o=>o.metric===k&&o.status==='missing'));
      const cells=[];
      let sameRecords=true;
      for(const o of r.observations){
        const v=byDay.get(slot(o));
        if(!v){sameRecords=false;continue}
        if(v.value!==o.value)cells.push({date:o.observedDate,metric:o.metric,old:o.value,now:v.value});
        if(Object.keys(v).length!==Object.keys(o).length||Object.keys(v).some(k=>v[k]!==o[k]))sameRecords=false;
      }
      cells.sort((a,b)=>a.date.localeCompare(b.date)||keys.indexOf(a.metric)-keys.indexOf(b.metric));
      const ok=sameRecords&&!changed.length&&input.diagnosisCase.caseId===r.diagnosisCase.caseId&&
        await intake.browserVersion(input)===r.inputVersion;
      states.push({status:ok?'same':'different',cells,gaps:changed});
    }
    return states;
  }
  async function compare(doc,file){return (await inspectSheet(doc,file)).map(r=>r.status)}
  return {encode,decode,read,inspectSheet,compare};
}
