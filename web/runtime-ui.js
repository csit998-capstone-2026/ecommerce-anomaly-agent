export function publicSnapshot(data) {
  return data?.sourceDeclaration?.catalogMatch==='uci-online-retail-201109';
}
function sameDeclaration(a,b) {
  return ['authenticated','synthetic','provenance','catalogMatch'].every(k=>a?.[k]===b?.[k]);
}
export function matchesRun(id,run,version) {
  if (!run || run.runId!==id || (version && run.inputVersion!==version)) return false;
  if (run.status!=='completed') return ['queued','running','cancelled','failed'].includes(run.status);
  const report=run.report,scope=report?.diagnosisCase,view=run.dashboard?.run;
  if (!report||!scope||!view||report.runId!==id||!run.inputVersion||
      report.inputVersion!==run.inputVersion) return false;
  if(!sameDeclaration(report.sourceDeclaration,run.sourceDeclaration)||
      !sameDeclaration(run.dashboard.sourceDeclaration,run.sourceDeclaration))return false;
  if(run.outcome!==report.outcome||view.outcome!==report.outcome)return false;
  for (const key of ['storeId','caseId','skuId']) {
    if (!scope[key]||scope[key]!==run[key]||scope[key]!==view[key]) return false;
  }
  return ['baselineWindow','anomalyWindow','salesSummary','verification','figures','sensitivity','weekdays','completion'].every(key=>
    JSON.stringify(view[key])===JSON.stringify((key.endsWith('Window')?scope:report)[key]));
}

const phaseLabel = { queued:'等待执行',starting:'安排任务',reading:'读取指标',repairing:'重试受影响的查询',
  ranking:'比较候选原因',verifying:'核对证据',reporting:'整理报告',
  completed:'生成报告',cancelled:'已取消',failed:'任务中断' };
const duration = value => !Number.isFinite(value) ? '—' : value<1000 ? value+' ms' : (value/1000).toFixed(1)+' 秒';
export function renderTiming(run) {
  const progress=run.progress;
  if(!progress)return '';
  const position=run.queuePosition ? '排队第 '+run.queuePosition+' 位' : phaseLabel[progress.phase];
  return [position, '等待 '+duration(run.queueMs), '执行 '+duration(run.elapsedMs),
    '读取 '+progress.reads+' 次',progress.repairs?'修复 '+progress.repairs+' 次':'',
    progress.blocked?'受限 '+progress.blocked+' 次':''].filter(Boolean).join(' · ');
}

const names={units_sold:'销量',visitors:'访客',stock_on_hand:'可售库存',paid_orders:'支付订单',
  price:'商品价格',promotion_active:'促销状态'};
const readTime=us=>!Number.isFinite(us)?'—':us>=1000?(us/1000).toFixed(2)+' ms':us+' μs';
function showAdapters(details,stats){
  const rows=details.querySelector('tbody');
  const note=details.querySelector('#operations-routes');
  rows.replaceChildren();
  note.textContent='';
  details.hidden=!stats?.calls;
  if(details.hidden)return;
  for(const [metric,label] of Object.entries(names)){
    const m=stats.metrics[metric];
    if(!m?.calls)continue;
    const row=document.createElement('tr');
    for(const value of [label,m.calls,m.rows,m.errors,m.aborted,readTime(m.duration.p50),readTime(m.duration.p95)]){
      const cell=document.createElement(row.cells.length?'td':'th');
      if(!row.cells.length)cell.scope='row';
      cell.textContent=String(value);
      row.append(cell);
    }
    rows.append(row);
  }
  const paths=stats.routes;
  const p=stats.physical;
  const inFlight=p?'在途 '+stats.active+' 次，等待退出 '+p.draining+' 次，峰值 '+p.peak+' 次。每个诊断最多并行读取 '+p.perTask+
    ' 项。工具超时 '+p.timeouts+' 次，拦截额外读取 '+p.blocked+' 次。':'';
  note.textContent=inFlight+'本地索引读取 '+paths.index+' 次，逐行扫描 '+paths.scan+' 次。'+
    '包括同步与后台导入，累计行数包含重查。统计适配器读取与批次核对耗时，每项保留最近 '+stats.window+' 次样本，μs 表示微秒。';
}

const operationNames={validate:'数据预检',submit:'提交诊断',receipt:'核对回执',progress:'查询任务',preview:'预览补查',
  revise:'提交复核',cancel:'取消任务',export:'下载报告',diagnose:'即时诊断',assistant:'报告问答',
  dataset:'读取样例',evaluation:'实验结果',other:'其他请求'};
const remedies={
  sharing:'共享回执已达上限。请打开近期任务或取消复用后单独运行。',
  retention:'重复提交保护记录已满，请保留当前页面，待释放后重试。',
  interrupted:'连接提前断开。先到近期任务确认是否已受理，再重试同一份数据。',
  version:'数据或报告版本有变化，请重新预检或打开最新报告。',
  duplicate:'该提交与已受理的任务存在冲突，请先在近期任务确认版本。',
  busy:'当前请求较多，请稍后重试。',
  gone:'记录或资源已不存在，请刷新页面核对。',
  access:'请在本机服务页面发起请求。',
  input:'请检查输入格式、文件大小及必填信息。',
  timeout:'请求超时，请先确认任务状态，必要时重试。',
  service:'服务暂不可用，恢复后请刷新状态。',
  state:'状态已经变化，请刷新查询。若实验数据未就绪，可继续使用经营诊断。',
  internal:'服务处理异常，请保留请求编号并核对当前版本。',
  integrity:'数据与预期版本不一致，已停止返回结果。请重新核对数据来源。',
};
export function requestReference(error){
  return /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(error?.requestId)?' 请求编号 '+error.requestId:'';
}

function showRequests(host,http){
  const output=host.querySelector('#operations-requests');
  const info=host.querySelector('#operations-guide');
  const history=host.querySelector('#operations-issues');
  const rows=host.querySelector('tbody');
  rows.replaceChildren();
  output.textContent=info.textContent='';
  history.replaceChildren();
  host.hidden=!http?.counts;
  if(host.hidden)return;
  const counts=http.counts;
  const problems=counts.rejected+counts.failed+counts.disconnected;
  host.querySelector('summary').textContent='请求排查'+(problems?' · '+problems+' 次未正常返回':'');
  output.textContent='收到 '+counts.total+' 次 · 处理中 '+counts.active+' · 正常响应 '+counts.responded+
    ' · 请求被拒 '+counts.rejected+' · 服务异常 '+counts.failed+' · 断开 '+counts.disconnected;
  for(const {operation,counts:n,latency} of http.operations){
    const tr=document.createElement('tr');
    for(const value of [operationNames[operation]||'其他',n.total,n.rejected,n.failed,n.disconnected,
      duration(latency.p50),duration(latency.p95)]){
      const cell=document.createElement(tr.cells.length?'td':'th');
      if(!tr.cells.length)cell.scope='row';
      cell.textContent=String(value);
      tr.append(cell);
    }
    rows.append(tr);
  }
  const count=http.issues.length;
  info.textContent='HTTP 回执与任务结果分开统计。每项耗时取最近 '+http.window+
    ' 次有响应的请求。健康检查和本页刷新不计入。'+(count?'以下为最近 '+count+' 条异常记录，最多保留 '+http.issueLimit+' 条。':'暂无异常请求。');
  for(const entry of http.issues){
    const li=document.createElement('li');
    const title=document.createElement('strong');
    title.textContent=(operationNames[entry.operation]||'其他请求')+' · '+(entry.status?'HTTP '+entry.status:'连接断开')+
      ' · '+new Date(entry.at).toLocaleTimeString('zh-CN',{hour12:false})+' · '+duration(entry.elapsedMs);
    const action=document.createElement('span');
    action.textContent=remedies[entry.reason]||'请核对相应环节。';
    const code=document.createElement('code');
    code.textContent='请求编号 '+entry.id;
    li.append(title,action,code);
    history.append(li);
  }
}

function validReads(adapters,capacity,count){
  if(!adapters?.physical)return true;
  const {physical:p,active,calls,metrics,routes}=adapters;
  if(!metrics||!routes||!count(active,calls,p.perTask,p.peak,p.blocked,p.deferred,p.draining,p.timeouts,
    routes.index,routes.scan,routes.adapter)||p.perTask<1)return false;
  if(active>capacity.occupied*p.perTask||p.peak>capacity.maxConcurrent*p.perTask||
    p.draining>active||active>p.peak||p.peak>calls||p.timeouts>calls||p.deferred>calls||
    routes.index+routes.scan+routes.adapter!==calls)return false;
  let pending=0,total=0;
  for(const row of Object.values(metrics)){
    if(!row||!count(row.active,row.calls,row.succeeded,row.errors,row.aborted)||
      row.calls!==row.active+row.succeeded+row.errors+row.aborted)return false;
    pending+=row.active;
    total+=row.calls;
  }
  return pending===active&&total===calls;
}

export function validOperations(data) {
  if(!data||!Number.isFinite(Date.parse(data.startedAt)))return false;
  const {capacity:c,counts:n,direct:d,keys:k,sharing:s}=data;
  const h=data.http?.counts;
  const count=(...xs)=>xs.every(v=>Number.isSafeInteger(v)&&v>=0);
  return !!(c&&n&&d&&k&&h&&
    count(n.accepted,n.completed,n.cancelled,n.failed,n.replayed,n.evictions,n.timedOut,
      c.queued,c.running,c.maxConcurrent,c.occupied,c.draining,c.retained,c.maxRecords,
      d.active,d.accepted,d.completed,d.failed,k.retained,k.protected,k.available,k.limit,
      h.total,h.active,h.responded,h.rejected,h.failed,h.disconnected)&&
    n.accepted===n.completed+n.cancelled+n.failed+c.queued+c.running&&n.timedOut<=n.failed&&
    n.accepted===n.evictions+c.retained&&c.retained<=c.maxRecords&&c.queued+c.running<=c.retained&&
    c.occupied===d.active+c.running+c.draining&&c.occupied<=c.maxConcurrent&&
    d.accepted===d.completed+d.failed+d.active&&validReads(data.adapters,c,count)&&
    k.limit===k.retained+k.protected+k.available&&
    (s===undefined?k.retained<=c.retained:
      !!s&&count(s.activeJoins,s.reportJoins,s.guardedCancels,s.retainedAliases)&&
      count(s.aliasLimit,s.refused,n.rejected,k.rejected)&&s.aliasLimit===k.limit-c.maxRecords-1&&
      s.retainedAliases<=s.aliasLimit&&s.refused+k.rejected<=n.rejected&&k.retained<k.limit&&
      k.retained>=s.retainedAliases&&s.retainedAliases<=s.activeJoins+s.reportJoins&&k.retained-s.retainedAliases<=c.retained&&
      (s.retainedAliases===0||k.retained>s.retainedAliases))&&
    h.total===h.active+h.responded+h.rejected+h.failed+h.disconnected);
}

export function operationsChange(previous,current) {
  if(!previous)return '首次读取，以下为本次启动以来的运行记录。';
  if(previous.startedAt!==current.startedAt)return '本地服务已重启，计数重新开始。旧任务可能已失效，请刷新近期任务。';
  const names=['completed','failed','cancelled','replayed'];
  const diff=names.map(k=>current.counts[k]-previous.counts[k]);
  const joins=['activeJoins','reportJoins'].map(key=>
    previous.sharing&&current.sharing?current.sharing[key]-previous.sharing[key]:0);
  if([...diff,...joins].some(n=>n<0))throw Error('Operating counters regressed');
  if(!diff.some(Boolean)&&!joins.some(Boolean))return '自上次读取以来，没有新增终态任务或重复提交。';
  return '自上次读取以来，完成 '+diff[0]+' 项，失败 '+diff[1]+' 项，取消 '+diff[2]+' 项，同键复用 '+diff[3]+' 次。'+
    (joins.some(Boolean)?'加入进行中任务 '+joins[0]+' 次，复用同版报告 '+joins[1]+' 次。':'');
}

export function operationsPanel(fetchJson) {
  const box=document.querySelector('#operations');
  const output=document.querySelector('#operations-stats');
  const stamp=document.querySelector('#operations-stamp');
  const details=document.querySelector('#operations-tools');
  const load=document.querySelector('#operations-load');
  const audit=document.querySelector('#operations-integrity');
  const keys=document.querySelector('#operations-keys');
  const requests=document.querySelector('#operations-http');
  const live=document.querySelector('#operations-live');
  const change=document.querySelector('#operations-change');
  const view=document.querySelector('#view-workbench');
  const visible=()=>box.open&&!view.hidden&&!document.hidden;
  let epoch=0,enabled=false,busy=false,wanted=false,timer,previous=null;
  function withdraw(){
    output.replaceChildren();
    showAdapters(details);
    showRequests(requests);
    keys.hidden=true;keys.textContent='';
    audit.hidden=true;audit.textContent='';
    change.textContent=load.textContent=stamp.textContent='';
  }
  function plan(){
    clearTimeout(timer);
    if(!busy&&visible()&&live.checked)timer=setTimeout(refresh,5000);
  }
  function reconcile(){
    if(visible()===enabled)return;
    enabled=!enabled;epoch++;
    clearTimeout(timer);
    wanted=false;
    if(enabled)void refresh();
    else withdraw();
  }
  async function refresh() {
    if(!visible())return;
    if(!enabled){reconcile();return}
    clearTimeout(timer);
    if(busy){wanted=true;return}
    busy=true;
    box.setAttribute('aria-busy','true');
    const turn=epoch;
    if(!previous||!stamp.textContent)stamp.textContent='正在读取运行状态…';
    let inconsistent=false;
    try{
      const data=await fetchJson('/api/operations');
      if(turn!==epoch||!visible())return;
      inconsistent=true;
      if(!validOperations(data))throw Error('Inconsistent snapshot');
      change.textContent=operationsChange(previous,data);
      const {capacity:c,counts:n,latency:d}=data;
      const lines=[
        ['并发占用',c.occupied+' / '+c.maxConcurrent],
        ['正在排队',c.queued],
        ['已完成',n.completed],
        ['已取消',n.cancelled],
        ['失败',n.failed+'（超时 '+n.timedOut+'）'],
        ['重复请求复用',n.replayed],
        ['等待 P95',duration(d.queue.p95)],
        ['执行 P95',duration(d.run.p95)],
      ];
      output.replaceChildren(...lines.map(([name,value])=>{
        const group=document.createElement('div');
        const label=document.createElement('dt'),item=document.createElement('dd');
        label.textContent=name;item.textContent=value;group.append(label,item);return group;
      }));
      showAdapters(details,data.adapters);
      showRequests(requests,data.http);
      const k=data.keys;
      keys.hidden=!k;
      const shared=data.sharing;
      keys.classList.toggle('warning',k?.available===0||!!shared&&shared.retainedAliases===shared.aliasLimit);
      keys.textContent=k?'提交回执 · 已关联 '+k.retained+' 项，淘汰后保护 '+k.protected+' 项，可用 '+k.available+' / '+k.limit+
        ' 项。已回收 '+k.reclaimed+' 项，因保护记录已满拒绝 '+k.rejected+' 次。'+
        (shared?'共享回执 '+shared.retainedAliases+' / '+shared.aliasLimit+' 项，因共享上限拒绝 '+shared.refused+' 次。':'')+
        (k.nextReleaseMs===null?'':'预计约 '+Math.max(1,Math.ceil(k.nextReleaseMs/1000))+' 秒后释放下一项。'):'';
      const check=data.integrity;
      audit.hidden=!check?.checked;
      audit.textContent=audit.hidden?'':['核对 '+check.checked+' 批','一致 '+check.verified+' 批','拒绝 '+check.rejected+' 批',
        '重新核对通过 '+check.recovered+' 次',check.empty?'原表无对应记录 '+check.empty+' 批':'',
        check.reordered?'已恢复原表顺序 '+check.reordered+' 批':''].filter(Boolean).join(' · ');
      const direct=data.direct;
      const ingress=data.ingress;
      const limits=direct&&ingress?[
        data.sharing?.activeJoins?'加入在途诊断 '+data.sharing.activeJoins+' 次':'',
        data.sharing?.reportJoins?'复用同版报告 '+data.sharing.reportJoins+' 次':'',
        data.sharing?.guardedCancels?'共享取消提醒 '+data.sharing.guardedCancels+' 次':'',
        data.receipts?.found?'核对找回 '+data.receipts.found+' 次':'',
        n.revisions?'复核提交 '+n.revisions+' 次':'',
        '后台拒绝 '+n.rejected+' 次','同步执行中 '+direct.active+' 个','同步拒绝 '+direct.rejected+' 次',
        '正在接收 '+ingress.active+' / '+ingress.limit+' 份','接收拒绝 '+ingress.rejected+' 次',
        '版本或键冲突 '+(n.conflicts+n.preconditionFailed)+' 次',n.queueTimedOut?'排队超时 '+n.queueTimedOut+' 次':'',
      ]:[];
      load.classList.toggle('warning',!!c.draining);
      load.textContent=(c.draining?c.draining+' 个已结束的诊断仍在等待后台退出，暂时占用执行名额。':'')+limits.filter(Boolean).join(' · ');
      stamp.textContent='更新于 '+new Date().toLocaleTimeString('zh-CN')+' · 计数自本次启动起累计。耗时统计最近 '+
        d.run.samples+' 个已执行的终态任务，P95 表示其中约 95% 的耗时不超过该值。';
      previous={startedAt:data.startedAt,counts:n,sharing:data.sharing};
    }catch{
      if(turn!==epoch||!visible())return;
      withdraw();
      stamp.textContent=inconsistent?'运行统计不一致，已隐藏该次数据。请重新刷新。':'暂时无法读取运行状态，请检查本地服务后刷新。';
    }finally{
      busy=false;
      box.setAttribute('aria-busy','false');
      if(wanted&&visible()){wanted=false;void refresh()}
      else plan();
    }
  }
  box.addEventListener('toggle',reconcile);
  document.addEventListener('visibilitychange',reconcile);
  new MutationObserver(reconcile).observe(view,{attributes:true,attributeFilter:['hidden']});
  live.addEventListener('change',()=>{
    stamp.setAttribute('aria-live',live.checked?'off':'polite');
    plan();
  });
  document.querySelector('#operations-refresh').addEventListener('click',refresh);
  return refresh;
}
