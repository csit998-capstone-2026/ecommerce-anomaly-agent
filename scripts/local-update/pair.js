// A pair is one adjacent transition, never a claim about the rest of the chain.
// No question or export is served from the child until both originals, reports
// and the change reconstructed from their difference agree.
export function createPair(api,agent){
  const format='commerce.diagnosis-pair.v1';
  const parts=['input','report','previous-input','previous-report'];
  const failure=()=>Error('未能核对相邻两版。请使用同一次补查保存的两版对照文件。');
  const need=value=>{if(!value)throw failure()};
  const exact=(v,keys)=>need(v&&typeof v==='object'&&!Array.isArray(v)&&
    Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k)));
  const scope=r=>({runId:r.runId,inputVersion:r.inputVersion});
  const same=(a,b)=>a.runId===b.runId&&a.inputVersion===b.inputVersion;
  const json=v=>new Blob([JSON.stringify(v)],{type:'application/json'});
  let used=false,closed=false,files,view,reader;
  const alive=()=>need(!closed);
  const size=(f,max)=>need(f instanceof Blob&&f.size>0&&f.size<=max*1048576);
  async function parse(f,max){
    size(f,max);
    const text=await api.fileText(f);alive();
    return api.parseUniqueJson(text);
  }
  async function load(m){
    if(m.type==='pair')return parse(m.file,35);
    exact(m.files,parts);
    const read=async prefix=>({input:await parse(m.files[prefix+'input'],1),report:await parse(m.files[prefix+'report'],16)});
    return {schema:format,previous:await read('previous-'),current:await read('')};
  }
  async function inspect(pair,s){
    exact(pair,['input','report']);
    const input=json(pair.input),report=json(pair.report);
    size(input,1);size(report,16);
    const r=await s.perform({type:'open',file:report});
    alive();need(await s.perform({type:'match',...scope(r),file:input}));
    alive();return r;
  }
  async function reconstruct(a,b,prior,live){
    const h=b.report.revision;
    need(h&&h.parentRunId===prior.runId&&h.parentVersion===prior.inputVersion);
    need(live.inputVersion!==prior.inputVersion&&live.runId!==prior.runId);
    const priorSequence=a.report.revision?.sequence??0;
    need(Number.isSafeInteger(priorSequence+1)&&h.sequence===priorSequence+1);
    const before=api.buildSupplementPlan(a.report,prior.inputVersion);
    const left=api.buildSupplementPlan(b.report,live.inputVersion);
    const changeRatio=prior.summary.changeRatio;
    need(h.previous.outcome===prior.outcome&&h.previous.changeRatio===changeRatio&&
      h.previous.cause===prior.lead&&h.previous.missing===before.total);
    // Existing IDs are unique in both originals. A legitimate replacement has
    // a new observation ID, including an update under the same source name.
    const old=new Set(a.input.observations.map(x=>x.observationId));
    const fresh=b.input.observations.filter(x=>!old.has(x.observationId));
    need(fresh.length===h.changes.length&&fresh.length>0&&fresh.length<=60);
    const {source,sourceUpdatedAt,fetchedAt}=fresh[0];
    need(fresh.every(x=>x.status==='ok'&&x.value!==null&&x.source===source&&
      x.sourceUpdatedAt===sourceUpdatedAt&&x.fetchedAt===fetchedAt));
    const entries=fresh.map(({metric,observedDate,value})=>({metric,observedDate,value}));
    const patch={source,sourceUpdatedAt,fetchedAt,entries};
    const changes=api.changedSlots(before,patch);
    need(await api.browserVersion(changes)===await api.browserVersion(h.changes));
    const next=await api.applySupplement(a.input,before,patch);
    need(await api.browserVersion(next)===live.inputVersion);
    return {changes,remaining:left.total,conflicts:left.conflictCount,
      previous:{...scope(prior),outcome:prior.outcome,lead:prior.lead,later:prior.later,changeRatio,
        remaining:before.total,missing:before.total,priorSequence}};
  }
  async function begin(m){
    need(!used);used=true;
    const earlier=agent.createSession(),later=agent.createSession();
    try{
      const data=await load(m);alive();
      exact(data,['schema','previous','current']);need(data.schema===format);
      const previous=await inspect(data.previous,earlier);
      const current=await inspect(data.current,later);
      const delta=await reconstruct(data.previous,data.current,previous,current);alive();
      if(m.type==='pack'){
        need(same(m,current)&&m.parentRunId===previous.runId&&m.parentVersion===previous.inputVersion);
        const file=json(data);size(file,35);
        return {file,...scope(current),parentRunId:previous.runId,parentVersion:previous.inputVersion};
      }
      files={input:data.current.input,report:data.current.report,
        'previous-input':data.previous.input,'previous-report':data.previous.report};
      view={...current,phase:'paired',delta};
      reader=later;return structuredClone(view);
    }catch{throw failure()}
    finally{earlier.close();if(reader!==later)later.close()}
  }
  async function perform(m){
    alive();
    if(m.type==='pair'||m.type==='pack')return begin(m);
    need(view&&same(m,view));
    if(m.type==='export'&&parts.includes(m.which))return JSON.stringify(files[m.which]);
    need(m.type==='question'||m.type==='evidence');
    const answer=await reader.perform(m);alive();return answer;
  }
  return {perform,close(){closed=true;reader?.close();reader=files=view=null}};
}
