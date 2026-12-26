// Unconfirmed requests keep the same key across a network loss or tab reload.
// Only opaque identifiers are retained. No business rows, SKUs or answers.
const pending = new Map();
const storageName = 'commerce-diagnosis-pending-v1';
try {
  for (const [version,key] of JSON.parse(sessionStorage.getItem(storageName) || '[]').slice(-24)) {
    if (/^[a-f0-9]{64}$/.test(version) && /^[a-z0-9-]{36}$/.test(key)) pending.set(version,key);
  }
} catch { /* Storage can be disabled. In-memory retries still work. */ }

function remember() {
  try { sessionStorage.setItem(storageName,JSON.stringify([...pending])); } catch { /* optional */ }
}

export function requestKey(version) {
  if (!pending.has(version)) {
    if (pending.size>=24) pending.delete(pending.keys().next().value);
    pending.set(version,crypto.randomUUID());
    remember();
  }
  return pending.get(version);
}
export function closeRequest(version,key) {
  if (pending.get(version)===key) { pending.delete(version); remember(); }
}
export function matchesRun(id,run,version) {
  if (!run || run.runId!==id || (version && run.inputVersion!==version)) return false;
  if (run.status!=='completed') return ['queued','running','cancelled','failed'].includes(run.status);
  const report=run.report,scope=report?.diagnosisCase,view=run.dashboard?.run;
  if (!report||!scope||!view||report.runId!==id||!run.inputVersion||
      report.inputVersion!==run.inputVersion) return false;
  if(run.outcome!==report.outcome||view.outcome!==report.outcome)return false;
  for (const key of ['storeId','caseId','skuId']) {
    if (!scope[key]||scope[key]!==run[key]||scope[key]!==view[key]) return false;
  }
  return ['baselineWindow','anomalyWindow','salesSummary','verification','figures'].every(key=>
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

export function operationsPanel(fetchJson) {
  const box=document.querySelector('#operations');
  const output=document.querySelector('#operations-stats');
  const stamp=document.querySelector('#operations-stamp');
  let epoch=0;
  async function refresh() {
    if (!box.open) return;
    const turn=++epoch;
    stamp.textContent='正在读取运行状态…';
    try{
      const data=await fetchJson('/api/operations');
      if(turn!==epoch||!box.open)return;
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
      stamp.textContent='更新于 '+new Date().toLocaleTimeString('zh-CN')+' · 计数自本次启动起累计。耗时统计最近 '+
        d.run.samples+' 个已执行的终态任务，P95 表示其中约 95% 的耗时不超过该值。';
    }catch{
      if(turn!==epoch)return;
      output.replaceChildren();
      stamp.textContent='暂时无法读取运行状态，请检查本地服务后刷新。';
    }
  }
  box.addEventListener('toggle',()=>{if(box.open)void refresh();else epoch++;});
  document.querySelector('#operations-refresh').addEventListener('click',refresh);
  return refresh;
}
