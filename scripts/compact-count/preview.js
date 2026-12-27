// The browser returns costs and already visible IDs. It does not return the
// raw input, observation IDs, text chunks, rankings or a replacement report.
export async function inspectCosts({createSession,table,selectReportContext,counters},m){
  const reject=()=>{throw Error('试算与当前报告不相符，请重新打开报告。')};
  if(!Number.isSafeInteger(m.file?.size)||m.file.size<1||m.file.size>16*1024*1024)reject();
  const blob=new Blob([await m.file.arrayBuffer()]);
  const session=createSession();
  let view;
  try{view=await session.perform({type:'open',file:blob})}finally{session.close()}
  const ids=view.evidence.map(x=>x.id);
  if(view.runId!==m.runId||view.inputVersion!==m.inputVersion||!Array.isArray(m.ids)||
    ids.length!==m.ids.length||ids.some((id,i)=>id!==m.ids[i]))reject();
  const data=JSON.parse(await blob.text());
  const facts=data.evidence.filter(x=>ids.includes(x.evidenceId));
  const lead=data.ranking[0]?.cause,later=data.verification.laterCause;
  const rates=counters(table),known=new Set(table.phrases.map(x=>x[0])),cache=new Map();
  function compact(s){
    if(!cache.has(s))cache.set(s,rates.compact(s));
    return cache.get(s);
  }
  function choose(limit,count){
    const selection=selectReportContext(facts,{lead,later},limit,count);
    const precise=selection.items.every(x=>x.mode==='summary'&&known.has(x.text));
    const bound=selection.items.reduce((s,x)=>s+compact(x.text),0);
    const chosen=selection.items.map(x=>({id:x.id,mode:x.mode}));
    const charge=selection.estimatedTokens;
    if(charge>limit||count&&charge!==bound||chosen.some(x=>!ids.includes(x.id)))reject();
    return {charge,chosen,bound,precise,over:precise&&bound>limit,check:!precise&&bound>limit};
  }
  const rows=[0,16,32,48,64,128,256,512,1024].map(limit=>({limit,density:choose(limit),compact:choose(limit,compact)}));
  return {runId:view.runId,inputVersion:view.inputVersion,lead:lead??null,ids,rows};
}
