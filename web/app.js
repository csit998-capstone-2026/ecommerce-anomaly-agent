import { evidenceIndex, mountReader, renderSalesMix } from './evidence-reader.js';
import { createReviewPanel, linkReviewSlot, renderVisitorSheet } from './supplements.js';
import {describeIssue,fileIssue,fileText,parseUniqueJson} from './input-format.js';
import { browserVersion,showIntake, intakeMessage, preflightMatches, localInputToIso, timeExplanation } from './intake.js';
import { outcomeLabels, renderCalendarFacts, renderSensitivity, renderOnsetReview } from './business-view.js';
import { pendingReceipt, locateReminder, claimRequest, alreadyChecking, lookupReminder, readConfirmed, recoveryHint, closeRequest, releaseRequest, capacityRefusal, pendingLimit, setUpReceipts } from './receipts.js';
import { matchesTask, matchesAdmission, samePublication, makePairPicker, alignedPair, revisionAnchor, publicSnapshot, requestReference, renderTiming, operationsPanel, renderReadTrail, budgetDetails, taskError } from './runtime-ui.js';
import { buildDatasetFromDailyCsv, dailyCaseId } from './daily-csv.js';
import { bindCsvPicker } from './csv-picker.js';

const $ = (selector) => document.querySelector(selector);
const causeNames = {
  stockout: '缺货', traffic_decline: '访客流量下降',
  conversion_decline: '转化下降', price_or_promotion_change: '价格或促销变化',
  unknown: '未知原因',
};
const verificationNames = {
  supported: '证据支持', needs_data: '待补查', contradicted: '证据冲突', insufficient: '证据不足',
};
const resultNames = { correct: '正确', incorrect: '错误', abstained: '证据不足' };
const scenarioNames = { ...causeNames, mixed: '混合原因', insufficient: '证据不足' };
const moduleOwners = {
  module1: 'Yan Zhuo', module2: 'Yan Han', module3: 'Zheng Sitian',
  module4: 'Li Yiheng', module5: 'Li Zhen',
};
const traceNames = {
  schedule: '任务调度', tool_decision: '工具调用决策', tool_result: '数据工具返回',
  rank: '候选原因排序', verify: '结论核验', stop: '停止诊断', repair: '局部修复',
  context: '诊断证据预算',
};
const traceReasonNames = {
  'Source, scope, prerequisite, and risk checks passed': '数据源、查询范围、前置条件和风险检查均已通过',
  'Write operation is blocked in safe mode': '安全模式下禁止写操作',
  'Data source is not active': '数据源未启用',
  'Data source is stale': '数据源已过期',
  'Data source is unavailable': '数据源不可用',
  'Metric is outside this diagnosis scope': '指标不在本次诊断范围内',
  'Tool does not provide the required metric': '工具不提供所需指标',
  'Tool prerequisite has not been satisfied': '工具调用前置条件未满足',
  'Tool policy is unavailable or invalid': '工具策略缺失或无效',
  'Business risk or permission mode requires approval': '业务风险或权限设置要求审批',
};
const businessMetricNames = {
  units_sold: '销量', paid_orders: '支付订单', visitors: '访客',
  stock_on_hand: '可售库存', price: '价格', promotion_active: '促销状态',
};
const metricNames = {
  redundant_nodes: '无效重跑节点数', redundantReruns: '无效重跑节点数',
  evidence_retention: '关键证据保留率', evidenceRetention: '关键证据保留率',
  unsafe_calls: '违规工具调用数', unauthorizedCallRate: '违规工具调用率',
  top1_accuracy: 'Top-1 排序准确率', top1Accuracy: 'Top-1 排序准确率',
  supported_conclusion_rate: '有证据支撑结论率', supportedConclusionRate: '有证据支撑结论率',
};
const escapeHtml = (value) => String(value ?? '—').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const textOrDash = (value) => value === null || value === undefined || value === '' ? '—' : String(value);
const causeName = (cause) => causeNames[cause] || textOrDash(cause);
const compactDate = (date) => /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date.slice(5).replace('-', '/') : textOrDash(date);
const windowLabel = (window) => window?.start && window?.end ? `${compactDate(window.start)} — ${compactDate(window.end)}` : '—';
const hasFiniteValue = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const number = (value, digits = 0) => hasFiniteValue(value) ? Number(value).toLocaleString('zh-CN', { maximumFractionDigits: digits }) : '—';
const currentView = {
  dashboard: null, evaluations: null, evaluationFallback: false, importedFile: null,
  dataset: null, datasetBody: null, datasetName: null, datasetKind: null, datasetVersion: 0,
  validation: null, activeRunId: null, activeRunFromHistory: false, sharedDecision:null, joined:null,
  completedRunId: null, assistantTopic:null, assistantMetrics:new Map(), assistantBusy: false, pollTimer: null, apiAvailable: false,
  activeVersion: null, historyEpoch: 0, pollEpoch: 0, chatEpoch: 0, preflightEpoch: 0,
  history: null, submitting:false, activeStatus:null, demoRunId: null, validatedBody:null, sourceRevision: 0, runSelection: 0,
};

function isDashboardPayload(value) {
  return value && typeof value === 'object' && value.run && typeof value.run === 'object' &&
    ['series', 'causes', 'evidence', 'sources', 'trace'].every((key) => Array.isArray(value[key]));
}
function isEvaluationPayload(value) {
  return value && typeof value === 'object' && Array.isArray(value.modules) && Array.isArray(value.cases);
}

function checkedPayload(result, validator, label) {
  if (result.status === 'rejected') return result;
  return validator(result.value) ? result : { status: 'rejected', reason: new Error(`${label}返回格式不完整`) };
}

async function fetchJson(url, options = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal, cache: 'no-store' });
    let data;
    try { data = await response.json(); }
    catch { throw new Error(`服务响应不是有效 JSON（HTTP ${response.status}）。`); }
    if (!response.ok) {
      const error = new Error(data?.error || `请求失败（HTTP ${response.status}）。`);
      error.status = response.status;
      error.code = data?.code;
      error.retryAfter = Number(response.headers.get('retry-after'));
      error.issue = data?.issue;
      error.requestId = response.headers.get('x-request-id');
      throw error;
    }
    return data;
  } finally { clearTimeout(timer); }
}

const refreshOperations = operationsPanel(fetchJson);
// The channel contains no task identity or operating data. A signal can only trigger a read.
let revisionChannel;
function notifyRevision(){
  try{revisionChannel?.postMessage('review-changed')}catch{}
}
const renderReview = createReviewPanel($('#review-panel'),{
  metrics:businessMetricNames, request:fetchJson, refresh:refreshHistory, readFile:fileText,
  open:(id,version,from)=>openHistoryRun(id,version,true,from),
  notify:notifyRevision,
  relink:run=>{
    $('#check-onset')?.remove();
    linkReviewSlot($('#review-panel'),$('#event-sequence'),run,businessMetricNames);
  },
  originalText:version=>currentView.validation?.inputVersion===version&&
    currentView.validatedBody===currentView.datasetBody?currentView.validatedBody:null,
  parseOriginal:text=>{
    const data=parseUniqueJson(text);
    const issue=fileIssue(data);
    if(issue)throw Error(describeIssue(issue));
    return data;
  },
  draftsChanged:()=>{if(currentView.history)renderRunHistory(currentView.history)}
});
setUpReceipts($('#pending-receipts'),{
  request:fetchJson,
  changed:()=>{showSubmissionScope();renderReview.reminder()},
  open:openReminder,
  dismissed:version=>{
    if(renderReview.dismissed(version))return;
    if(currentView.validation?.inputVersion!==version||currentView.activeRunId||currentView.submitting)return;
    const text='已忽略这条提醒。原任务可能已执行，再次诊断将使用新编号。';
    $('#run-error').hidden=true;
    $('#run-error').textContent='';
    $('#run-status').textContent=text;
    if(currentView.datasetKind==='csv')setCsvStatus(text,'success');
    if(['example','public-sample'].includes(currentView.datasetKind))$('#demo-feedback').textContent=text;
    $('#run-button').focus();
  }
});
function blockedReminder(){
  if(currentView.submitting||['queued','running'].includes(currentView.activeStatus))
    return '当前诊断仍在进行，请完成后再打开原任务。';
  if([...document.querySelectorAll('#review-panel input')].some(el=>el.value))
    return '当前补查表单仍有内容，请先核对并保存或清空后再打开原任务。';
  return null;
}
async function openReminder(receipt,live){
  const blocked=blockedReminder();
  if(blocked)return blocked;
  const selection=currentView.runSelection;
  const failure='未能确认原任务的数据版本，已保留提醒。';
  let task;
  try{task=await readConfirmed(fetchJson,receipt)}
  catch{return failure}
  if(!live()||selection!==currentView.runSelection||blockedReminder())
    return '当前内容已变化，已保留提醒。';
  if(currentView.publication?.runId===task.runId&&!samePublication(currentView.publication,task))return failure;
  location.hash='workbench';
  const {runId:id,inputVersion:version}=receipt;
  const loaded=await openHistoryRun(id,version,true,null,task);
  return loaded&&currentView.activeRunId===id&&currentView.activeVersion===version?null:failure;
}
try{
  revisionChannel=new BroadcastChannel('commerce-diagnosis-review-v1');
  revisionChannel.onmessage=event=>{if(event.data==='review-changed')void renderReview.check()};
}catch{}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void renderReview.check()});
function showStep(n) {
  document.querySelectorAll('.workflow-steps span').forEach((el,i)=>{
    if (i===n-1) el.setAttribute('aria-current','step');
    else el.removeAttribute('aria-current');
    el.classList.toggle('done',i<n-1);
  });
}

let evaluationPromise,studyPromise;
function ensureExperiments(){
  studyPromise??=import('./operator-review.js').then(module=>module.mountReview(fetchJson)).catch(()=>{
    studyPromise=null;
    $('#operator-review').textContent='未能载入实验对照，请刷新页面。';
  });
  evaluationPromise??=loadExperiments().catch(()=>{
    $('#experiment-provenance').textContent='实验数据暂时不可用。工作台可继续使用。';
    evaluationPromise=null;
  });
}

async function loadExperiments(){
  void loadMockComparison();
  const [rawEvaluation]=await Promise.allSettled([fetchJson('/api/evaluations/latest')]);
  const evaluationResult = checkedPayload(rawEvaluation, isEvaluationPayload, '评测接口');
  let evaluations;
  let fallback = false;
  if (evaluationResult.status === 'rejected') {
    fallback = true;
    try {
      const demo = await fetchJson('./data/demo.json');
      if (!isEvaluationPayload(demo?.evaluations)) throw new Error('演示文件格式不完整');
      evaluations = demo.evaluations;
    } catch {
      evaluations = { provenance: 'unavailable', synthetic: null, modules: [], cases: [] };
    }
  } else {
    evaluations = evaluationResult.value;
  }
  currentView.evaluations = evaluations;
  currentView.evaluationFallback = fallback;
  renderEvaluations(evaluations, fallback);
  renderExperimentProvenance(evaluations, fallback);
}

async function loadData(){
  const historyEpoch=++currentView.historyEpoch;
  const [healthResult,runsResult,assistantStatus]=await Promise.allSettled([
    fetchJson('/api/health'),fetchJson('/api/runs'),fetchJson('/api/assistant/status'),
  ]);
  currentView.apiAvailable=healthResult.status==='fulfilled';
  setApiStatus();
  renderAssistantStatus(assistantStatus.status==='fulfilled'?assistantStatus.value:null);
  if (historyEpoch!==currentView.historyEpoch) return;
  if (runsResult.status === 'fulfilled' && Array.isArray(runsResult.value?.runs)) {
    renderRunHistory(runsResult.value);
  } else renderRunHistory(null);
}

function provenanceLabel(data, fallback, isEvaluation) {
  if (isEvaluation) {
    if (data?.provenance === 'unavailable') return '实验数据不可用';
    if (fallback || /ui-demo|demo-values/i.test(data?.provenance || '')) return '界面演示数据 · 非实验结果';
    if (data?.provenance === 'not-run') return '尚未运行模块评测';
    if (data?.synthetic && data?.generatedAt) return '合成测试集 · 程序评测结果';
    return '实验来源未核验';
  }
  if(publicSnapshot(data))return 'UCI 公开汇总 · 版本一致';
  const declared = data?.sourceDeclaration?.synthetic;
  if (declared === true) return '合成数据（上传者声明）';
  if (declared === false) return '非合成（上传者声明，未核验）';
  return '数据类型未声明 · 来源未核验';
}

const defaultAssistantQuestions = [
  '需要准备哪些数据？', '如何上传经营数据？', '诊断后可以问什么？',
];

function renderAssistantStatus(status) {
  const connected = status?.mode === 'local-report' && status.modelConfigured === false;
  const badge = $('#assistant-mode');
  badge.className = `assistant-mode-badge ${connected ? '' : 'error'}`;
  badge.textContent = connected ? '本地报告问答 · 未接入大模型'
    : '问答服务未连接';
  if (!connected) $('#assistant-feedback').textContent = '问答服务暂不可用。可先在“数据与诊断”导入并运行任务。';
}

function renderAssistantSuggestions(questions) {
  const selected = Array.isArray(questions) ? questions.filter((item) =>
    typeof item === 'string' && item.trim() && item.length <= 120).slice(0, 4) : [];
  const container = $('#assistant-suggestions');
  container.replaceChildren();
  const already=new Set(Array.from(document.querySelectorAll('#assistant-readings button'),el=>el.dataset.question));
  for (const question of selected.length ? selected : defaultAssistantQuestions) {
    if(already.has(question))continue;
    already.add(question);
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.question = question;
    button.textContent = question;
    button.disabled = currentView.assistantBusy;
    container.appendChild(button);
  }
}

function appendAssistantMessage(role, message, referenceIds = []) {
  const article = document.createElement('article');
  article.className = `assistant-message ${role === 'user' ? 'is-user' : 'is-assistant'}`;
  const label = document.createElement('strong');
  label.textContent = role === 'user' ? '你' : '本地报告助手';
  const paragraph = document.createElement('p');
  paragraph.textContent = message;
  article.append(label, paragraph);
  if (Array.isArray(referenceIds) && referenceIds.length) {
    const references = document.createElement('div');
    references.className = 'assistant-references';
    const heading = document.createElement('strong');
    heading.textContent = '报告证据引用';
    references.appendChild(heading);
    for (const id of referenceIds.filter((value) => typeof value === 'string').slice(0, 12)) {
      const item = document.createElement('a');
      item.href = '#' + evidenceTarget(currentView.completedRunId, id);
      item.textContent = id;
      const evidence=currentView.dashboard?.evidence?.find(row=>row.evidenceId===id);
      if(!evidence){references.append(item);continue}
      const wrap=document.createElement('span');
      wrap.className='citation-chip';
      const name=document.createElement('span');
      const against=evidence.polarity==='contradicts';
      name.textContent=causeName(evidence.cause)+' · '+(against?'反证':'支持');
      wrap.classList.toggle('against',against);
      item.setAttribute('aria-label',name.textContent+'，打开原始记录 '+id);
      wrap.append(name,item);
      references.append(wrap);
    }
    const first=references.querySelector('a');
    if(first){
      const jump=document.createElement('button');
      jump.className='answer-citations';jump.type='button';
      jump.textContent=references.querySelectorAll('a').length+' 条证据 ↓';
      jump.addEventListener('click',()=>focusCitation(first));
      label.className='answer-label';label.append(jump);
    }
    article.appendChild(references);
  }
  const log = $('#assistant-messages');
  log.appendChild(article);
  $('#assistant').classList.remove('is-welcome');
  requestAnimationFrame(()=>{
    // A key press can target an older citation before this frame runs.
    if(!article.isConnected||log.lastElementChild!==article||log.contains(document.activeElement)||
        $('#view-assistant').hidden)return;
    if(article.offsetHeight>log.clientHeight-20){
      log.scrollTop+=article.getBoundingClientRect().top-log.getBoundingClientRect().top-6;
    }else log.scrollTop=log.scrollHeight;
  });
}

let launching=false;
let launchError='';
function hasDraft(){
  return Boolean($('#csv-file').files.length||[...document.querySelectorAll('#csv-import-form input:not([type=checkbox])')]
    .some(input=>input.value!==input.defaultValue));
}

function renderAssistantEntry(){
  const linked=Boolean(currentView.completedRunId);
  const working=launching||currentView.submitting||['queued','running'].includes(currentView.activeStatus);
  const loadingHistory=currentView.activeRunFromHistory&&currentView.activeRunId&&!currentView.activeStatus&&$('#run-error').hidden;
  const file=currentView.datasetKind&&currentView.datasetKind!=='example';
  const protect=file||hasDraft();
  const latest=currentView.history?.runs?.find(r=>r.status==='completed');
  const recent=$('#assistant-resume');
  const note=$('#assistant-launch-note');
  const error=!$('#run-error').hidden?$('#run-error').textContent:(protect?'':launchError);
  $('#assistant').classList.toggle('is-linked',linked);
  $('#assistant').classList.toggle('is-welcome',!linked&&!$('#assistant-messages').children.length);
  $('#assistant-heading').textContent=linked?'解读诊断报告':'这件商品为什么卖少了？';
  $('#assistant-linked').hidden=!linked;
  $('#assistant-launch').hidden=$('#assistant-intro').hidden=linked;
  $('#assistant-workbench-link').textContent=working||loadingHistory?'查看任务进度':protect?'继续导入与诊断':'导入经营报表';
  $('#assistant-demo').hidden=Boolean(protect||loadingHistory);
  $('#assistant-demo').disabled=working;
  $('#assistant-demo').textContent=working?'正在诊断…':'试用合成示例';
  recent.hidden=Boolean(!latest||working||loadingHistory||protect||linked);
  if(!recent.hidden){
    recent.textContent='继续最近的报告　'+latest.storeId+' / '+latest.skuId;
    recent.dataset.resume=latest.runId;
  }
  note.classList.toggle('error',Boolean(error&&!working));
  note.textContent=working?'任务处理中，完成后可在这里查看结果。':
    error|| (loadingHistory?'正在载入所选报告…':
    file?'已选经营报表，请在工作台核对预检结果并开始诊断。':
    protect?'有未完成的报表导入，请先核对选中的文件和日期。':
    currentView.activeStatus==='cancelled'?'任务已取消，可重新选择数据。':
    '支持按日 CSV 或 JSON，每次诊断一家店的一个商品。');
}

const topicLabels={stockout:'缺货',traffic_decline:'访客流量',conversion_decline:'支付转化',price:'价格',promotion_active:'促销'};
function setTopic(topic){
  currentView.assistantTopic=topic??null;
  $('#assistant-topic').hidden=!topic;
  $('#assistant-topic span').textContent=topic?'当前话题 · '+topicLabels[topic.subject]:'';
}
function matchesTopic(reply,prior){
  const topic=reply.topic;
  if(topic===undefined)return reply.continued===undefined;
  if(!topic||Object.keys(topic).length!==3||topic.runId!==currentView.completedRunId||
    topic.inputVersion!==currentView.activeVersion||typeof topic.subject!=='string'||!Object.hasOwn(topicLabels,topic.subject))return false;
  if(reply.continued!==undefined&&(reply.continued!==true||prior?.subject!==topic.subject))return false;
  const offer=['price','promotion_active'].includes(topic.subject);
  const cause=offer?'price_or_promotion_change':topic.subject;
  return reply.referenceIds.every(id=>{
    const item=currentView.dashboard?.evidence?.find(row=>row.evidenceId===id);
    return item?.cause===cause&&(!offer||item.observationIds?.some(key=>currentView.assistantMetrics.get(key)===topic.subject));
  });
}
const pairPicker=makePairPicker($('#pair-picker'),
  ()=>currentView.assistantBusy||$('#view-assistant').hidden||!currentView.completedRunId,
  message=>sendAssistantMessage(message,{shortcut:true}));

function setChatContext(runId, dashboard = null, revision = null, observations = []) {
  if (currentView.completedRunId === runId) {renderAssistantEntry();return;}
  currentView.chatEpoch++;
  forgetCitation();
  pairPicker.reset();
  setTopic(null);
  currentView.assistantMetrics=new Map(observations.map(row=>[row.observationId,row.metric]));
  setAssistantBusy(false);
  currentView.completedRunId = runId;
  $('#assistant-messages').replaceChildren();
  $('#assistant-input').value='';
  $('#assistant-input').placeholder=runId?'问问销量、访客、库存或下一步该核对什么':'问问如何导入报表，或先用示例体验诊断';
  $('#assistant-feedback').className = '';
  $('#assistant-feedback').textContent = runId?'回答仅供排查，请复核原始记录。':'回车发送，Shift + 回车换行';
  $('#assistant-linked details').open=false;
  const readings=$('#assistant-readings');
  readings.replaceChildren();
  if (runId && dashboard?.run) {
    const scope = dashboard.run;
    const summary=scope.salesSummary;
    const origin=publicSnapshot(dashboard)?'UCI 公开汇总':dashboard.sourceDeclaration?.synthetic===true?'合成数据':
      dashboard.sourceDeclaration?.synthetic===false?'非合成声明待核验':'来源待核验';
    $('#assistant-scope').textContent=scope.skuId+' · '+origin+' · '+windowLabel(scope.anomalyWindow)+
      (revision?' · 补查复核 '+revision.sequence:'');
    $('#assistant-context').textContent = '门店 '+scope.storeId+' · 任务 '+runId;
    const ratio=summary?.changeRatio;
    const measured=Number.isFinite(ratio)&&!summary.gap?
      '日均销量'+(ratio===0?'持平':(ratio>0?'上升 ':'下降 ')+(scope.sensitivity?.displayPercent??number(Math.abs(ratio)*100,1)+'%'))+'。':'';
    appendAssistantMessage('assistant',measured+(outcomeLabels[scope.outcome]||'诊断完成')+'。'+scope.recommendation);
    pairPicker.attach(readings,dashboard);
    for(const [key,text] of Object.entries({visitors:'访客变化多少？',stock:'库存有几天为零？',conversion:'支付转化变化多少？',price:'价格变化多少？'})){
      const figure=scope.figures?.[key];
      if(figure?.state!=='available'||!figure.citations?.length)continue;
      const button=document.createElement('button');
      button.type='button';
      button.dataset.question=button.textContent=text;
      readings.append(button);
    }
    if(scope.completion){
      const button=document.createElement('button');
      button.id='assistant-completion';
      button.type='button';
      button.dataset.question=button.textContent='缺报销量会影响 10% 门槛吗？';
      readings.append(button);
    }
    if(scope.weekdays&&scope.weekdays.level!=='stable'){
      const button=document.createElement('button');
      button.id='assistant-weekday';
      button.type='button';
      button.dataset.question=button.textContent='星期构成会影响判断吗？';
      readings.append(button);
    }
    if(scope.sensitivity){
      const button=document.createElement('button');
      button.type='button';
      button.dataset.question=button.textContent='异常判断有多稳定？';
      readings.append(button);
    }
    renderAssistantSuggestions(['销量下降了多少？', '为什么销量下降？', '主要证据有哪些？',
      revision?'补查后结论有什么变化？':'还需要补查哪些数据？']);
  } else {
    $('#assistant-context').textContent = '';
    $('#assistant-scope').textContent='';
    renderAssistantSuggestions(defaultAssistantQuestions);
  }
  readings.hidden=!readings.children.length;
  renderAssistantEntry();
}

async function runAssistantExample(){
  if(launching||$('#assistant-demo').hidden||$('#demo-run').disabled||currentView.submitting||hasDraft())return;
  launching=true;
  launchError='';
  renderAssistantEntry();
  $('#demo-sample').value='02';
  $('#demo-sample').dispatchEvent(new Event('change'));
  try{
    await runDemo();
    if(!currentView.activeRunId&&!currentView.completedRunId&&/失败|错误|未通过|未取得/.test($('#demo-feedback').textContent)){
      launchError=$('#demo-feedback').textContent;
    }
  }finally{
    launching=false;
    renderAssistantEntry();
  }
}

function setAssistantBusy(busy) {
  currentView.assistantBusy = busy;
  $('#assistant-send').disabled = busy;
  $('#assistant-input').disabled = busy;
  $('#assistant-send').textContent = busy ? '正在查询…' : '发送';
  document.querySelectorAll('#assistant-suggestions button,#assistant-readings button,#assistant-topic button').forEach((button) => { button.disabled = busy; });
}

async function sendAssistantMessage(rawMessage,{shortcut=false}={}) {
  const message = String(rawMessage || '').trim();
  if (currentView.assistantBusy) return;
  if (!message || message.length > 2000) {
    $('#assistant-feedback').className = 'error';
    $('#assistant-feedback').textContent = '问题需要 1–2000 个字符。';
    return;
  }
  const runId = currentView.completedRunId;
  const chatEpoch=currentView.chatEpoch;
  const pair=pairPicker.match(message);
  const topic=pair?null:currentView.assistantTopic;
  const draft=shortcut?$('#assistant-input').value:'';
  appendAssistantMessage('user', message);
  $('#assistant-input').value = '';
  $('#assistant-feedback').className = '';
  $('#assistant-feedback').textContent = runId ? '正在查阅当前诊断报告……' : '正在获取数据导入指引……';
  setAssistantBusy(true);
  try {
    const reply = await fetchJson('/api/assistant/messages', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...(runId ? { runId } : {}), message, ...(topic?{topic}:{}) }),
    }, 15_000);
    if (chatEpoch!==currentView.chatEpoch || runId !== currentView.completedRunId) return;
    if (reply?.mode !== 'local-report' || typeof reply.answer !== 'string') {
      throw new Error('问答接口返回格式不完整。');
    }
    if(runId){
      const available=new Set(currentView.dashboard?.context?.items?.map(e=>e.id));
      const ids=reply.referenceIds;
      if(reply.runId!==runId||reply.inputVersion!==currentView.activeVersion||
        !Array.isArray(ids)||ids.length>8||ids.some(id=>!available.has(id))||new Set(ids).size!==ids.length||!matchesTopic(reply,topic)||
        pair&&!alignedPair(pair,reply)){
        setTopic(null);
        throw Error('回答与当前报告的任务、版本或证据不一致。请重新打开该报告。');
      }
    }
    setTopic(runId?reply.topic:null);
    appendAssistantMessage('assistant', reply.answer, reply.referenceIds);
    renderAssistantSuggestions(reply.suggestions);
    $('#assistant-feedback').textContent = runId
      ? '请结合原始记录复核。'
      : '导入报表或选择合成示例后可追问。';
  } catch (error) {
    if (chatEpoch!==currentView.chatEpoch || runId !== currentView.completedRunId) return;
    if([404,409,410].includes(error?.status))setTopic(null);
    $('#assistant-input').value = draft||message;
    $('#assistant-feedback').className = 'error';
    $('#assistant-feedback').textContent = `问答失败：${error?.name === 'AbortError' ? '请求超时' : error?.message || '服务不可用'}。${draft?'已保留输入框中的草稿。':'问题已保留，可重试。'}`+requestReference(error);
  } finally {
    if(chatEpoch===currentView.chatEpoch) {
      setAssistantBusy(false);
      if(draft)$('#assistant-input').value=draft;
      if (!shortcut&&!$('#view-assistant').hidden) $('#assistant-input').focus();
    }
  }
}

function setApiStatus() {
  const pill = $('#api-status');
  pill.className = `status-pill ${currentView.apiAvailable ? '' : 'error'}`;
  pill.innerHTML = `<span class="status-dot"></span>${currentView.apiAvailable ? '本地服务已连接' : '本地服务未连接'}`;
  $('#updated-at').textContent = '任务仅存于本机内存';
}

function renderExperimentProvenance(data, fallback) {
  const banner = $('#experiment-provenance');
  banner.className = 'provenance-banner demo';
  banner.textContent = data?.provenance === 'unavailable'
    ? '实验接口与本地演示文件均未加载。请确认项目服务已启动后刷新页面。'
    : fallback
    ? '当前为界面演示数据，非程序评测结果，不能证明算法性能。'
    : data?.provenance === 'not-run'
      ? '尚未运行程序评测。请执行 npm run eval 后刷新；这里不会使用工作台上传的数据。'
      : `当前展示${provenanceLabel(data, false, true)}。与上传诊断数据相互独立；合成案例结果不能外推为真实业务准确率。`;
}

function renderResultProvenance(data) {
  const banner = $('#provenance-banner');
  banner.className = 'provenance-banner demo';
  if(publicSnapshot(data)){
    banner.textContent='与内置公开汇总一致 · Chen (2015) · UCI Online Retail · DOI 10.24432/C5BW33 · CC BY 4.0。仅比对输入版本，未验证原始交易。';
    return;
  }
  const declaration = data?.sourceDeclaration || {};
  banner.innerHTML = `<strong>本次结果来源：</strong>${escapeHtml(currentView.importedFile || '历史诊断任务')}；${escapeHtml(provenanceLabel(data, false, false))}。` +
    ` provenance=${escapeHtml(declaration.provenance ?? '未声明')}。该声明由上传者提供，系统未验证数据来源；诊断建议需人工复核。`;
}

function reportRange(window){
  if(!window?.start||!window?.end)return '—';
  return window.start.replaceAll('-','/')+' 至 '+(window.start.slice(0,4)===window.end.slice(0,4)?
    compactDate(window.end):window.end.replaceAll('-','/'));
}

function renderDashboard(data, fallback, observations) {
  const run = data?.run || {};
  $('#scope-store').textContent = textOrDash(run.storeId || data?.storeId);
  $('#scope-sku').textContent = textOrDash(run.skuId || data?.skuId);
  $('#scope-baseline').textContent = reportRange(run.baselineWindow || data?.baselineWindow);
  $('#scope-anomaly').textContent = reportRange(run.anomalyWindow || data?.anomalyWindow);
  $('#diagnosis-source').className = 'data-badge demo';
  $('#diagnosis-source').textContent = provenanceLabel(data, fallback, false);
  $('#result-overview').dataset.outcome=run.outcome||'uncertain';
  renderKpis(data);
  renderSensitivity($('#sensitivity'),run.sensitivity,run.weekdays,$('#weekday-warning'));
  renderOnsetReview($('#onset-review'),data);
  renderCalendarFacts($('#event-sequence'),data,id=>'#'+evidenceTarget(currentView.completedRunId,id),observations);
  renderDecisionPath(data);
  renderTrend(data?.series || [], run);
  renderCauses(data?.causes || [], run?.verification || data?.verification);
  renderEvidence(data?.evidence || [], observations, run, data?.series);
  renderTrace(data?.trace || [], run?.recommendation || data?.recommendation);
  renderSources(data?.sources || []);
  renderBoundaries(data, Boolean(data?.sourceDeclaration));
}

function renderKpis(data) {
  const run = data?.run || {};
  const sales = run.salesSummary;
  const gap = run.verification?.salesGap || sales?.gap;
  const trusted = !gap && Number.isFinite(sales?.changeRatio);
  const displayed=run.sensitivity?.displayPercent;
  const sign=trusted?(sales.changeRatio>0?'+':sales.changeRatio<0?'-':''):'';
  const salesDelta=!trusted?'—':displayed?.startsWith('不足')?
    (sales.changeRatio>0?'上升':'下降')+displayed:sign+(displayed??number(Math.abs(sales.changeRatio)*100,1)+'%');
  const salesNote = trusted
    ? `对照期 ${number(sales.baselineDailyAverage, 2)} → 异常期 ${number(sales.anomalyDailyAverage, 2)} 件/日`
    : ({
      stale: '销量记录过期，有效天数不足',
      missing_units: '成交件数覆盖不足，需补查',
      conflict: '同日销量冲突，需核对来源',
      zero_baseline: '对照期日均销量为零',
    }[gap] || '暂无可核对的销量变化');
  const topCause = Array.isArray(data?.causes) ? [...data.causes].filter((item) => hasFiniteValue(item.score) && Number(item.score) > 0).sort((a, b) => Number(b.score) - Number(a.score))[0] : null;
  const sources = Array.isArray(data?.sources) ? data.sources : [];
  const available = sources.filter((item) => sourceStatus(item) === 'ok').length;
  const focus={
    normal:{title:'诊断状态',value:'未触发异常',note:'照常监测当前商品',tone:'teal'},
    joint:{title:'原因核验',value:'同期变化',note:'需按渠道复核访客与转化',tone:'amber'},
    incomparable:{title:'诊断状态',value:'暂不可比',note:'先核对对照期和销量记录',tone:'amber'}
  }[run.outcome];
  const {visitors,stock}=run.figures||{};
  const cards = [
    { title: '日均销量变化', value: salesDelta, note: salesNote, tone: '' },
    focus ?? (run.verification?.status === 'supported' && topCause
      ? { title: '首位候选原因', value: causeName(topCause.cause), note: '建议优先排查，仍需业务复核', tone: 'teal' }
      : { title: '原因核验', value: '暂不归因',
          note: topCause ? '候选“' + causeName(topCause.cause) + '”未通过核验' : '本轮未确认具体原因', tone: 'amber' }),
    visitors?.state==='available' ? {
      title:'日均访客变化',value:(visitors.changeRatio>0?'+':'')+number(visitors.changeRatio*100,1)+'%',
      note:number(visitors.before.value,1)+' → '+number(visitors.after.value,1)+' 人/日',tone:'violet'
    } : { title: '记录的证据', value: `${Array.isArray(data?.evidence) ? data.evidence.length : 0} 条`, note: '含支持与反对证据', tone: 'violet' },
    stock?.state==='available' ? {
      title:'零库存天数',value:stock.zeroDays+' 天',
      note:'观察期有效 '+stock.days+' / '+stock.total+' 天'+(stock.first?' · 首次 '+stock.first.slice(5):''),tone:stock.zeroDays?'amber':'teal'
    } : { title: '可用数据来源', value: sources.length ? `${available} / ${sources.length}` : '—', note: '错误与缺失单独记录', tone: 'amber' },
  ];
  $('#kpi-grid').innerHTML = cards.map((card) => `<div class="kpi-card ${card.tone}"><div class="kpi-title">${escapeHtml(card.title)}</div><div class="kpi-value">${escapeHtml(card.value)}</div><div class="kpi-note">${escapeHtml(card.note)}</div></div>`).join('');
}

function inWindow(date, window) { return !!(window?.start && window?.end && date >= window.start && date <= window.end); }

function renderTrend(series, run) {
  const rows = series.filter((row) => row?.date).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  renderTrendTable(rows);
  const wrap = $('#trend-chart');
  const conflicts = rows.flatMap((row) => Object.entries(row.metricStates || {})
    .filter(([, state]) => state === 'conflict')
    .map(([metric]) => `${row.date} ${businessMetricNames[metric] || metric}`));
  const conflictNote = conflicts.length
    ? ` 数据冲突已留白：${conflicts.slice(0, 5).join('、')}${conflicts.length > 5 ? `等 ${conflicts.length} 处` : ''}。`
    : '';
  if (rows.length < 2 || rows.filter((row) => hasFiniteValue(row.units_sold)).length < 2) { wrap.innerHTML = '<div class="muted-empty">暂无足够的销量时序数据。</div>'; $('#trend-note').textContent = `缺失值不会按 0 绘制。${conflictNote}`; return; }
  wrap.innerHTML = '<div class="chart-tooltip" hidden></div>';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'trend-svg'); svg.setAttribute('viewBox', '0 0 740 251');
  svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', '销量和访客每日相对走势，双指标各自归一化');
  svg.innerHTML = '<defs><linearGradient id="salesFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#2d82e3" stop-opacity=".20"/><stop offset="100%" stop-color="#2d82e3" stop-opacity="0"/></linearGradient></defs>';
  const left = 35, right = 721, top = 16, bottom = 212;
  const maxSales = Math.max(1, ...rows.filter((r) => hasFiniteValue(r.units_sold)).map((r) => Number(r.units_sold)));
  const maxVisitors = Math.max(1, ...rows.filter((r) => hasFiniteValue(r.visitors)).map((r) => Number(r.visitors)));
  const first = Date.parse(rows[0].date);
  const span = Date.parse(rows.at(-1).date) - first;
  const x = (i) => left + (right - left) * (Date.parse(rows[i].date) - first) / span;
  const y = (value, max) => bottom - Number(value) / max * (bottom - top);
  for (let level = 0; level <= 4; level++) {
    const yy = bottom - level * (bottom - top) / 4;
    svgNode(svg, 'line', { x1: left, y1: yy, x2: right, y2: yy, class: 'chart-grid' });
    const label = svgNode(svg, 'text', { x: 5, y: yy + 4, class: 'chart-label' }); label.textContent = `${level * 25}`;
  }
  const split = rows.findIndex((r) => inWindow(r.date, run?.anomalyWindow));
  if (split > 0) {
    const splitX = x(split) - (x(split) - x(split - 1)) / 2;
    svgNode(svg, 'line', { x1: splitX, y1: top, x2: splitX, y2: bottom, stroke: '#ebbd9e', 'stroke-dasharray': '4 4' });
    const splitLabel = svgNode(svg, 'text', { x: splitX + 6, y: top + 11, class: 'chart-label' }); splitLabel.textContent = '异常期';
  }
  const segments = (metric, max) => {
    const parts = [];
    let current = [];
    rows.forEach((row, i) => {
      if (current.length && i > 0 && Date.parse(row.date) - Date.parse(rows[i-1].date) > 86400000) {
        parts.push(current);
        current = [];
      }
      if (hasFiniteValue(row[metric])) current.push([x(i), y(row[metric], max)]);
      else if (current.length) { parts.push(current); current = []; }
    });
    if (current.length) parts.push(current);
    return parts;
  };
  const pathOf = (points) => points.map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join(' ');
  for (const points of segments('units_sold', maxSales)) {
    if (points.length > 1) {
      svgNode(svg, 'path', { d: `${pathOf(points)} L${points.at(-1)[0]},${bottom} L${points[0][0]},${bottom} Z`, class: 'chart-area' });
      svgNode(svg, 'path', { d: pathOf(points), class: 'line-sales' });
    }
  }
  for (const points of segments('visitors', maxVisitors)) {
    if (points.length > 1) svgNode(svg, 'path', { d: pathOf(points), class: 'line-visitors' });
  }
  rows.forEach((row, i) => {
    if (i % Math.max(1, Math.floor(rows.length / 7)) === 0 || i === rows.length - 1) {
      const label = svgNode(svg, 'text', { x: x(i), y: 237, class: 'chart-label', 'text-anchor': 'middle' });
      label.textContent = compactDate(row.date);
    }
    if (!hasFiniteValue(row.units_sold)) return;
    const point = svgNode(svg, 'circle', { cx: x(i), cy: y(row.units_sold, maxSales), r: 4, class: 'chart-point chart-focus-point', tabindex: '0', 'aria-label': `${row.date}，销量 ${number(row.units_sold)} 件，访客 ${number(row.visitors)} 人，库存 ${number(row.stock_on_hand)} 件` });
    const show = () => {
      const tooltip = wrap.querySelector('.chart-tooltip');
      tooltip.hidden = false;
      tooltip.innerHTML = `<strong>${escapeHtml(row.date)}</strong><span>销量 ${escapeHtml(number(row.units_sold))} 件 · 访客 ${escapeHtml(number(row.visitors))} 人</span><span>库存 ${escapeHtml(number(row.stock_on_hand))} 件</span>`;
      tooltip.style.left = `${Math.min(79, Math.max(0, x(i) / 740 * 100))}%`;
      tooltip.style.top = `${Math.max(0, y(row.units_sold, maxSales) / 251 * 100 - 30)}%`;
    };
    point.addEventListener('mouseenter', show); point.addEventListener('focus', show);
    point.addEventListener('mouseleave', () => wrap.querySelector('.chart-tooltip').hidden = true);
    point.addEventListener('blur', () => wrap.querySelector('.chart-tooltip').hidden = true);
  });
  wrap.appendChild(svg);
  $('#trend-note').textContent = `销量与访客曲线分别按各自最大值缩放到 0–100；缺失日期留白，不按 0 处理。悬停或聚焦数据点可读实际数值。${conflictNote}`;
}

function renderTrendTable(rows) {
  $('#trend-rows').innerHTML = rows.length ? rows.map((row) => {
    const states = Object.entries(row.metricStates || {}).filter(([, status]) => status !== 'ok');
    const state = states.length ? states.map(([metric, status]) =>
      `${businessMetricNames[metric] || metric}：${{
        conflict: '冲突', partial: '部分缺失', missing: '缺失', error: '错误',
        stale: '过期', partial_stale: '已剔除过期记录',
      }[status] || status}`).join('；') : '已记录';
    return `<tr><th scope="row">${escapeHtml(row.date)}</th><td>${escapeHtml(number(row.units_sold))}</td><td>${escapeHtml(number(row.visitors))}</td><td>${escapeHtml(number(row.stock_on_hand))}</td><td>${escapeHtml(number(row.price, 2))}</td><td>${row.promotion_active === null || row.promotion_active === undefined ? '—' : row.promotion_active ? '进行中' : '未进行'}</td><td>${escapeHtml(state)}</td></tr>`;
  }).join('') : '<tr><td colspan="7">暂无按日数据。</td></tr>';
}

function svgNode(parent, tag, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, String(value)));
  parent.appendChild(node); return node;
}

function renderCauses(causes, verification) {
  if(verification?.screening){
    $('#cause-list').textContent=verification.screening.outcome==='normal'?
      '本轮销量变化未触发异常阈值，暂不展示原因排名。':'对照期缺少可比较的销量基线，无法可靠排序。';
    const box=$('#verification-summary');
    box.className='verification-box';
    box.textContent=verification.reason||outcomeLabels.normal;
    return;
  }
  const sorted = [...causes].sort((a, b) => Number(b.score) - Number(a.score));
  const max = Math.max(1e-9, ...sorted.map((item) => Math.max(0, Number(item.score) || 0)));
  $('#cause-list').innerHTML = sorted.length ? sorted.slice(0, 4).map((item, index) => {
    const explanation = String(item.explanation || item.reason || '暂无说明').replace(/仍缺少：([^。]+)/, (_, metrics) => `仍缺少：${metrics.split('、').map((metric) => businessMetricNames[metric] || metric).join('、')}`);
    const width = hasFiniteValue(item.score) ? Math.max(0, Math.min(100, Number(item.score) / max * 100)) : 0;
    return `<div class="cause-row"><div class="cause-row-top"><span class="cause-label"><small>${String(index + 1).padStart(2, '0')}</small>${escapeHtml(causeName(item.cause))}</span><strong class="cause-score">${escapeHtml(number(item.score, 3))}</strong></div><div class="cause-track"><div class="cause-fill" style="width:${width}%"></div></div><div class="cause-note">${escapeHtml(explanation)}</div></div>`;
  }).join('') : '<div class="muted-empty">暂无候选原因。</div>';
  const status = typeof verification === 'string' ? verification : verification?.status;
  const reason = typeof verification === 'object' ? verification?.reason : '';
  const box = $('#verification-summary');
  box.className = `verification-box ${status && status !== 'supported' ? 'needs-data' : ''}`;
  box.innerHTML = `<span aria-hidden="true">${status === 'supported' ? '✓' : '!'}</span><span><strong>结论核验：${escapeHtml(verificationNames[status] || '待执行')}</strong><br>${escapeHtml(reason || '请结合证据列表复核候选原因。')}</span>`;
}

function evidenceTarget(runId, evidenceId) {
  return 'evidence/' + encodeURIComponent(runId) + '/' + encodeURIComponent(evidenceId);
}

// The same evidence can appear in several answers. Keep the exact anchor, only for
// the lifetime of a single trip from this page's transcript to the matching reader.
let citationReturn=null;
function focusCitation(item){
  if(!item?.isConnected||$('#view-assistant').hidden)return;
  item.focus({preventScroll:true});
  const host=$('#assistant-messages'),view=host.getBoundingClientRect(),target=item.getBoundingClientRect();
  host.scrollTop+=target.top-view.top+(target.height-view.height)/2;
  item.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
}
function forgetCitation(){
  citationReturn=null;
  $('#back-to-answer')?.remove();
}
function currentCitation(point){
  return point?.item.isConnected&&point.run===currentView.completedRunId&&point.epoch===currentView.chatEpoch&&
    point.version===currentView.activeVersion&&point.item.hash===point.hash;
}
function showAnswerReturn(details){
  if(!currentCitation(citationReturn)||citationReturn.hash!==location.hash||details.id!==location.hash.slice(1))return;
  const link=document.createElement('a');
  link.id='back-to-answer';link.href='#assistant';link.textContent='← 返回这条回答';
  details.querySelector('summary').after(link);
}

const evidenceReaders=new WeakMap();
function renderEvidence(evidence, observations = [], run, series) {
  $('#citation-notice').hidden=true;
  const list = $('#evidence-list');
  list.replaceChildren();
  if (!evidence.length) {
    list.textContent = '暂无记录的诊断证据。';
    return;
  }
  const describe = evidenceIndex(observations, run, series);
  for (const item of evidence) {
    const details = document.createElement('details');
    details.id = evidenceTarget(currentView.completedRunId, item.evidenceId);
    details.className = 'evidence-detail';
    const against = item.polarity === 'contradicts';
    const view = describe(item);
    details.innerHTML = `<summary><span class="evidence-polarity ${against ? 'contradicts' : ''}">${against ? '反对证据' : '支持证据'}</span> <strong>${escapeHtml(causeName(item.cause))} · ${escapeHtml(item.evidenceId)}</strong><p>${escapeHtml(item.explanation || item.summary || '')}</p><small>查看 ${view.rows.length} 条原始观测 · ${view.dates.length} 天 · ${view.metrics.length} 项指标</small></summary>`;
    // A long report only needs raw rows for the evidence the operator opens.
    let show;
    const ensure=()=>show??=mountReader(details, view, businessMetricNames, item.evidenceId);
    details.addEventListener('toggle', () => {if(details.open)ensure()});
    evidenceReaders.set(details, day=>ensure()(day));
    list.appendChild(details);
  }
}

function showBudgetLinks(host,rows){
  if(!rows?.length||!currentView.completedRunId)return;
  const note=document.createElement('p');
  note.textContent='原报告有 '+rows.length+' 项证据。未纳入问答正文的证据仍可查看，点击任一条可核对原始记录。';
  const list=document.createElement('ul');
  list.className='budget-links';
  for(const {fact,id,mode,cost} of rows){
    const row=document.createElement('li');
    const item=document.createElement('a');
    item.href='#'+evidenceTarget(currentView.completedRunId,id);
    const desc=document.createElement('span');
    desc.textContent=causeName(fact.cause)+' · '+(fact.polarity==='contradicts'?'反对':'支持');
    const tag=document.createElement('strong');
    tag.textContent=mode+(cost===null?'':' · '+cost+' Token');
    if(cost===null)item.className='omitted';
    const code=document.createElement('small');
    code.textContent=id;
    item.append(desc,tag,code);
    row.append(item);list.append(row);
  }
  host.append(note,list);
}

$('#back-to-tools').addEventListener('click',()=>{
  const target=$('#module-path')?.children[2];
  if(!target||$('#result-overview').hidden)return;
  target.click();
  target.focus({preventScroll:true});
  target.scrollIntoView({block:'start',behavior:'instant'});
});

function jumpToReadTrail(host){
  const trail=$('#read-trail');
  if(trail.hidden)return;
  const button=document.createElement('button');
  button.type='button';button.className='secondary-button';
  button.setAttribute('aria-controls','read-trail');
  button.textContent='核对每次读取';
  button.addEventListener('click',()=>{
    if(trail.hidden)return;
    $('#back-to-tools').hidden=false;
    trail.open=true;
    trail.querySelector('summary').focus({preventScroll:true});
    trail.scrollIntoView({block:'start',behavior:'instant'});
  });
  host.append(button);
}

function renderDecisionPath({ run, sourceDeclaration, trace, causes, context, contextBudgetTokens, tokenAccounting, synthetic, evidence }) {
  const selected=budgetDetails({context,contextBudgetTokens,evidence});
  const verdict = run.verification;
  const banner = $('#demo-verdict');
  banner.className = verdict?.status === 'supported' ? 'supported' : 'needs-review';
  const status = ['normal','joint'].includes(run.outcome)?outcomeLabels[run.outcome]:
    verificationNames[verdict?.status] || '待核验';
  if(run.outcome==='normal')banner.className='normal';
  const publicExample = publicSnapshot({sourceDeclaration});
  const source = synthetic === true ? '合成数据 · ' : publicExample ? 'UCI 历史交易 · ' : '';
  banner.textContent = source + (run.outcome==='normal'?(verdict?.reason||status):status + '　' + (verdict?.reason || ''));
  const orderCheck = verdict?.orderCheck;
  $('#order-check').hidden = !orderCheck;
  $('#order-check').textContent = orderCheck ?
    `同星期对齐 · ${orderCheck.days} 个可比日。支付订单合计 ${number(orderCheck.expectedOrders,2)} → ${number(orderCheck.currentOrders)} 单，每单件数 ${number(orderCheck.expectedUnitsPerOrder,2)} → ${number(orderCheck.currentUnitsPerOrder,2)} 件，合计销量 ${number(orderCheck.expectedUnits,2)} → ${number(orderCheck.currentUnits)} 件。` : '';
  const days = w => Math.round((Date.parse(w.end) - Date.parse(w.start))/86400000)+1;
  const s = run.salesSummary;
  const coverage = $('#coverage-note');
  const sparse = s && (s.baselineDays < days(run.baselineWindow) || s.anomalyDays < days(run.anomalyWindow));
  coverage.hidden = !sparse && !publicExample;
  coverage.textContent = !s ? '' : (publicExample ? 'Chen (2015) · UCI Online Retail · CC BY 4.0。仅有交易汇总。' : '') +
    `有效销量日为对照期 ${s.baselineDays}/${days(run.baselineWindow)} 天、异常期 ${s.anomalyDays}/${days(run.anomalyWindow)} 天。缺日不补零。`;
  const events = kind => trace.filter(e => e.kind === kind);
  const actions = events('tool_decision');
  const count = action => actions.filter(e => e.decision === action).length;
  const metrics = (run.queriedMetrics || []).map(key => businessMetricNames[key] || key);
  const checks = events('verify');
  const distinct=[...new Set(metrics)];
  const completed='完成 '+metrics.length+' 次查询，涉及 '+distinct.length+' 种指标。'+
    (metrics.length>distinct.length?'其中复查 '+(metrics.length-distinct.length)+' 次。':'')+
    (distinct.length?'已查询'+distinct.join('、')+'。':'');
  const initialCount=events('tool_result').filter(e=>e.step<checks[0]?.step).length;
  const later=metrics.slice(initialCount);
  const extra=later.filter(name=>metrics.indexOf(name)>=initialCount);
  const repeated=later.filter((name,i)=>metrics.indexOf(name)!==initialCount+i);
  const afterCheck=(extra.length?'随后补查'+[...new Set(extra)].join('、')+'。':'')+
    (repeated.length?'复查'+repeated.join('、')+'。':'')+
    (later.length?'已按查询结果重新排序。':'本次未完成额外查询。');
  const firstCheck = checks[0]?.detail?.replace(/^\w+:\s*/, '');
  const reruns = events('repair');
  const order = causes.map(item => causeName(item.cause)).join('、');
  const items = selected?context.items:[];
  const summary = items.filter(item => item.mode === 'summary').length;
  const routes=actions.filter(e=>e.route&&e.decision==='execute');
  const switches=routes.filter(e=>e.route.fallback).length;
  const access=routes.length?' 工具选择备用路径 '+switches+' 次。放行后还需要核对返回内容。':'';
  const modules = [
    ['任务调度', `${events('schedule').length} 批调度`,
      events('schedule').map(e => e.detail.replace(/^调度任务：/, '')
        .replace(/sales/g, '销量').replace(/traffic/g, '访客').replace(/rank/g, '原因排序').replace(/verify/g, '核验')).join(' → ')
        + '。' + (reruns.length ? reruns.map(r => r.detail).join(' ') : '本轮无局部重跑。')],
    ['上下文预算', selected?`${number(context?.estimatedTokens)} / ${number(contextBudgetTokens)} Token`:'明细不可用',
      !selected?'当前报告的问答预算无法核对，请刷新任务状态。':
      `问答保留 ${items.length - summary} 项全文、${summary} 项摘要，省略 ${context?.omittedIds?.length ?? 0} 项。` +
      (tokenAccounting === 'provided-counter' ? '本地分词器逐条统计正文，不含消息格式开销。' : 'Token 用量由本地算法估算。')],
    ['调用决策', `放行 ${count('execute')} 次`,
      `阻止 ${count('block')} 次，请求审批 ${count('request_approval')} 次。`+completed+access],
    ['原因排序', `${causes.length} 个候选`,
      `共排序 ${events('rank').length} 次。候选顺序为${order || '暂无'}。下方列出得分和证据，排序分数不代表因果概率。`],
    ['核验补查', `${checks.length} 次核验`,
      (checks.length > 1 ? `初次核验发现${firstCheck}。` : '') +
      afterCheck],
  ];
  const group = $('#module-path');
  const prior=group.dataset.owner===currentView.completedRunId?
    [...group.children].findIndex(item=>item.getAttribute('aria-pressed')==='true'):-1;
  group.dataset.owner=currentView.completedRunId||'';
  group.replaceChildren();
  for (const [index, [title, subtitle, detail]] of modules.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-controls', 'path-detail');
    button.innerHTML = `<strong>M${index + 1} · ${title}</strong><span>${escapeHtml(subtitle)}</span>`;
    button.addEventListener('click', () => {
      for (const other of group.children) other.setAttribute('aria-pressed', String(other === button));
      const panel=$('#path-detail');
      panel.textContent = title + '　' + subtitle + '。' + detail;
      if(index===1)showBudgetLinks(panel,selected);
      if(index===2)jumpToReadTrail(panel);
    });
    group.appendChild(button);
  }
  (group.children[prior]||group.lastElementChild).click();
}

function renderTrace(trace, recommendation) {
  $('#trace-list').innerHTML = trace.length ? trace.map((item) => {
    const title = typeof item === 'string' ? item : item.title || traceNames[item.kind] || item.action || '执行步骤';
    const detail = typeof item === 'string' ? '' : item.detail || item.reason || '';
    const localized = String(detail).replace(/^(needs_data|supported|contradicted|insufficient):/, (_, status) => `${verificationNames[status] || status}：`).replace(/\b(units_sold|paid_orders|visitors|stock_on_hand|price|promotion_active)\b/g, (metric) => businessMetricNames[metric] || metric);
    return `<li><strong>${escapeHtml(title)}${item.metric ? ` · ${escapeHtml(businessMetricNames[item.metric] || item.metric)}` : ''}</strong>${escapeHtml(traceReasonNames[localized] || localized)}</li>`;
  }).join('') : '<li><strong>暂无执行轨迹</strong>接口尚未提供步骤记录。</li>';
  $('#recommendation').innerHTML = `<strong>经营建议</strong>${escapeHtml(Array.isArray(recommendation) ? recommendation.join('；') : recommendation || '暂无建议。')}`;
}

function sourceStatus(source) {
  if (Number(source.conflicts) > 0) return 'conflict';
  if (Number(source.stale) > 0) return Number(source.stale) === Number(source.records) ? 'stale' : 'partial_stale';
  if (source.status) return source.status;
  if (Number.isFinite(Number(source.records)) && Number.isFinite(Number(source.missing))) {
    if (Number(source.error) > 0) return Number(source.error) + Number(source.missing) >= Number(source.records) ? 'error' : 'partial_error';
    if (Number(source.records) === 0 || Number(source.missing) >= Number(source.records)) return 'missing';
    return Number(source.missing) > 0 ? 'partial' : 'ok';
  }
  return 'unknown';
}

function renderSources(sources) {
  $('#source-list').innerHTML = sources.length ? sources.map((source) => {
    const status = sourceStatus(source);
    const definition = source.definition || source.metricDefinition || businessMetricNames[source.metric] || '';
    const updatedAt = source.updatedAt || source.sourceUpdatedAt || source.latestUpdate;
    const problems = [['error','错误'],['missing','缺失'],['conflicts','冲突'],['stale','过期']]
      .filter(([key]) => Number(source[key]) > 0)
      .map(([key,label]) => '，' + escapeHtml(source[key]) + ' 条' + label).join('');
    const counts = Number.isFinite(Number(source.records)) ? ` · ${escapeHtml(source.records)} 条记录${problems}` : '';
    const label = { ok: '可用', partial: '部分缺失', missing: '缺失', partial_error: '部分错误', error: '错误', conflict: '冲突待核验', stale: '过期', partial_stale: '部分过期' }[status] || '待核验';
    return `<div class="source-item"><div><strong>${escapeHtml(source.name || source.source || '未命名来源')}</strong><small>${escapeHtml(definition)}${counts}${updatedAt ? ` · 更新 ${escapeHtml(updatedAt)}` : ''}</small></div><span class="source-state ${status === 'ok' ? '' : 'missing'}">${escapeHtml(label)}</span></div>`;
  }).join('') : '<div class="muted-empty">暂无数据来源信息。</div>';
}

function renderBoundaries(data, imported = false) {
  const syntheticDeclaration = imported ? data?.sourceDeclaration?.synthetic : data?.synthetic;
  const boundaries = [
    ['01', '仅查询经营数据，不自动改价、补货或执行其他写操作。'],
    ['02', '第一阶段仅覆盖单店、单 SKU 的销量下降诊断。'],
    ['03', '排序分数不等于真实因果概率；冲突或缺失证据需要补查或暂缓结论。'],
    ['04', publicSnapshot(data)?'输入与内置 UCI 公开汇总一致。仅有正向交易记录，不能据此判断缺货或客流变化。':`当前结果来源：${imported ? data?.sourceDeclaration?.provenance ?? '未声明' : data?.provenance || '未提供'}${imported ? '（上传者自述，未核验）' : ''}；合成数据：${syntheticDeclaration === true ? '是' : syntheticDeclaration === false ? imported ? '否（上传者自述）' : '否（接口声明）' : '未声明'}。`],
  ];
  $('#run-boundary').innerHTML = boundaries.map(([index, content]) => `<div class="boundary-item"><b>${index}</b><span>${escapeHtml(content)}</span></div>`).join('');
}

function comparisonRows({ scheduler, budget, policy, module4, module5, ablations, missedSupported }) {
  const single = module4.singleTop1;
  const mixed = module4.mixedTop2;
  const direct = module5.directAssertionComparison;
  const difference = (after, before, unit) => (after > before ? '+' : '') + (after - before) + ' ' + unit;
  const fraction = (hits, total) => hits + '/' + total;
  const paired = (metric) => metric.baseline === metric.full
    ? '均为 ' + fraction(metric.full, metric.denominator)
    : fraction(metric.baseline, metric.denominator) + ' → ' + fraction(metric.full, metric.denominator);
  return [
    {
      title: '任务调度与局部修复', metric: '节点执行总次数 ↓', baseline: '先到先执行，全图重跑',
      before: scheduler.baseline.totalExecutions, after: scheduler.full.totalExecutions,
      delta: difference(scheduler.full.totalExecutions, scheduler.baseline.totalExecutions, '次'),
      method: `在 ${scheduler.caseCount} 张任务图中，${scheduler.faultCases} 张注入故障。按异常程度与依赖关系排程，只重跑失败节点及其下游。`,
      check: `保留原顺序、仅加局部修复也执行 ${scheduler.fifoLocal.totalExecutions} 次。完整方法在 ${scheduler.full.dependencyValidCases} 例中满足依赖约束。执行次数不能直接换算成真实耗时。`,
    },
    {
      title: '动态上下文预算', metric: '保留关键事实 ↑', baseline: '同预算，按到达顺序取摘要',
      before: fraction(budget.fifoSummary.retainedFacts, budget.requiredFacts),
      after: fraction(budget.full.retainedFacts, budget.requiredFacts),
      delta: difference(budget.full.retainedFacts, budget.fifoSummary.retainedFacts, '项'),
      method: `对 ${budget.caseCount} 组工具输出用相同估算器和摘要。完整方法优先留存重要证据，预算有余时再补全文。`,
      check: `按估算预算最多容纳 ${budget.oracleMaxFacts} 项事实。${budget.fullyFeasibleCases} 个预算充足的案例中，完整保留全部事实的有 ${budget.full.completeFeasibleCases} 个。Token 是估计值，尚未验证模型计费。`,
    },
    {
      title: '工具调用决策', metric: '决策正确数 ↑', baseline: '仅检查权限与审批',
      before: fraction(policy.baseline.correct, policy.caseCount), after: fraction(policy.full.correct, policy.caseCount),
      delta: difference(policy.full.correct, policy.baseline.correct, '例'),
      method: '在权限检查之外，依次核对数据源状态、指标范围、工具能力、前置条件和风险，选择执行、阻止或请求审批。',
      check: `误执行从 ${policy.baseline.unauthorizedExecutions} 次变为 ${policy.full.unauthorizedExecutions} 次。三类标签由脚本预设且数量均衡，仅验证决策，没有执行真实写操作。`,
    },
    {
      title: '多源证据原因排序', metric: '单原因首位命中 ↑', baseline: '按固定规则排序',
      before: fraction(single.baseline, single.denominator), after: fraction(single.full, single.denominator),
      delta: difference(single.full, single.baseline, '例'),
      method: `在相同数据上综合时序、质量与反证评分。${mixed.caseCount} 个混合原因案例中，前两名覆盖的标签数${paired(mixed)}。`,
      check: `去掉时序项后，混因覆盖变为 ${fraction(ablations.withoutTemporal.mixedHits, mixed.denominator)}。去掉质量项为 ${fraction(ablations.withoutQuality.mixedHits, mixed.denominator)}，去掉反证为 ${fraction(ablations.withoutCounterEvidence.mixedHits, mixed.denominator)}。混因场景仍需检验时序权重。`,
    },
    {
      title: '结论核验与定向补查', metric: '指标查询总次数 ↓', baseline: '同一核验器，固定顺序补查',
      before: module5.queries.baseline, after: module5.queries.full,
      delta: difference(module5.queries.full, module5.queries.baseline, '次'),
      method: `按证据缺口选择下一项查询。两种补查策略正确决策数${paired(module5.correct)}，查询成本可单独比较。`,
      check: `完整方法有 ${module5.abstained.full} 例保留判断，其中 ${missedSupported} 例按标签可归因。另与全量读取后直接断言相比，错误强结论从 ${direct.unsafe.baseline} 次变为 ${direct.unsafe.full} 次。`,
    },
  ];
}

const replayScenes = [
  ['访客查询首次失败', '同一份报表，比较整轮重启和局部修复各读了几次数据。'],
  ['给问答证据设上限', '优先级不变，只改变计数方法。用本地分词器复核实际正文长度。', [['32','32 Token'],['96','96 Token'],['1024','1,024 Token']]],
  ['库存工具是否获准调用', '比较正常来源与受限来源，记录工具实际被调用的次数。', [['stale','来源过期'],['approval','高风险，需审批']]],
  ['缺货能解释初跌吗', '同一组完整经营记录，只切换时序判断。比较缺货和流量下降的得分。'],
  ['追查缺货之前的变化', '重放曾经漏判的合成回归案例。用同一查询上限检查能否找到更早出现的线索。'],
];
let replayVersion = 0;
function selectReplay(index) {
  replayVersion++;
  const [title, prompt, options] = replayScenes[index];
  $('#replay-title').textContent = `M${index+1} 现场对照 · ${title}`;
  $('#replay-prompt').textContent = prompt;
  const parameter = $('#replay-parameter');
  parameter.replaceChildren(...(options || []).map(([value,label]) => new Option(label,value)));
  parameter.hidden = !options;
  const run = $('#replay-start');
  const output = $('#replay-output');
  const clear = () => {
    replayVersion++;
    run.disabled = false;
    run.textContent = '运行对照';
    output.replaceChildren();
  };
  parameter.onchange = clear;
  clear();
  run.onclick = async () => {
    const version = ++replayVersion;
    run.disabled = true;
    run.textContent = '正在计算…';
    output.textContent = '用同一份合成输入重新运行两组方法…';
    try {
      const query = options ? (index === 1 ? '?budget=' : '?condition=') + encodeURIComponent(parameter.value) : '';
      const result = await fetchJson('/api/experiments/replay/' + (index+1) + query, {}, 12000);
      if (version !== replayVersion) return;
      if (result.synthetic !== true || result.module !== index+1) throw Error('Invalid result');
      output.innerHTML = formatReplay(result);
      if (!$('#view-experiments').hidden) $('#replay').scrollIntoView({block:'nearest', behavior:'instant'});
    } catch {
      if (version === replayVersion) output.textContent = '未能完成对照，请检查本地服务与开发依赖后重试。';
    } finally {
      if (version === replayVersion) { run.disabled = false; run.textContent = '运行对照'; }
    }
  };
}

function formatReplay(result) {
  const { module, before, after } = result;
  const path = keys => keys.map(key => businessMetricNames[key] || key).join(' → ');
  const labels = [
    ['整轮重启','局部修复'],['密度估算','按分词数选择'],
    ['正常查询',result.condition === 'approval' ? '高风险请求' : '来源已过期'],
    ['关闭时序判断','加入时序判断'],['按分差停止','追查初跌线索'],
  ];
  const notes = [
    result.sameVerdict && after.preservedSales ? '两边的首位候选和核验状态相同。局部修复复用了首轮销量结果。' : '请核对两侧结果。',
    'cl100k_base 分别统计每条正文，未计提示词和消息格式开销。未调用外部模型。',
    '只记录审批决策。没有批准操作，也没有对库存执行写入。',
    '缺货与流量同分时按固定顺序排列。纳入时间后，晚出现的缺货不能单独解释初跌。',
    '此例已用于调试。多查一项的价值在于检验一个更早的解释，不能据此推断总体准确率。',
  ];
  function side(row,i) {
    let main, detail;
    if (module === 1) {
      main = `工具读取 ${row.reads} 次`;
      detail = path(row.log);
    } else if (module === 2) {
      main = `复核 ${row.tokens} / ${result.budget} Token` + (row.tokens > result.budget ? ' · 超限' : '');
      detail = `选择时计 ${row.counted}。全文 ${row.full} 项，摘要 ${row.summary} 项，省略 ${row.omitted} 项。`;
    } else if (module === 3) {
      const action = { execute:'放行',block:'阻止',request_approval:'申请审批' }[row.action];
      main = `${action} · 读取库存 ${row.reads} 次`;
      detail = '核验结果为' + verificationNames[row.verdict] + '。';
    } else if (module === 4) {
      main = '首位为' + causeName(row.top);
      detail = `缺货 ${number(row.stockout,3)}，流量下降 ${number(row.traffic,3)}。`;
    } else {
      main = verificationNames[row.verdict] + ' · ' + row.queries.length + ' 次查询';
      detail = path(row.queries) + '。' + row.reason;
    }
    return `<div><span>${escapeHtml(labels[module-1][i])}</span><strong>${escapeHtml(main)}</strong><p>${escapeHtml(detail)}</p></div>`;
  }
  return `<div class="replay-pair">${side(before,0)}${side(after,1)}</div><p>合成单例 · ${escapeHtml(notes[module-1])}</p>`;
}

$('#extended-review').addEventListener('toggle', async (event) => {
  const target = $('#extended-content');
  if (!event.currentTarget.open || target.dataset.busy) return;
  target.dataset.busy = '1';
  target.textContent = '正在核对本地复核记录…';
  try {
    const data = await fetchJson('/api/evaluations/extended', {}, 10000);
    const {m1,m2,m3,m4,m5,shift,supply,publicReplay:uci} = data;
    if (data.synthetic !== true || uci.synthetic !== false || uci.hasCauseLabels !== false) throw Error();
    const comparisons = [
      ['故障修复', number(m1.restart)+' → '+number(m1.local)+' 次节点执行',
        `${number(m1.cases)} 个可恢复条件。整图重跑改为局部修复。固定顺序局部修复也用 ${number(m1.fixed)} 次，未验证优先级本身能提速。`],
      ['片段预算', `${m2.exceeded} → ${m2.corrected} 次超限`,
        `${m2.cases} 个输入用 cl100k_base 分词复核，比较估算与按实计数。同按实计数，顺序截取保留 ${m2.fifo} 个关键事实，优先选择保留 ${m2.retained} 个，共 ${m2.available} 个。未计提示词。`],
      ['调用前复核', `${m3.cached} → ${m3.live} 次不应执行的读取`,
        `${m3.paired} 次状态改变，比较沿用原许可与每次复核。另有 ${number(m3.cases)} 个策略条件，较强对照和当前方法分别判对 ${number(m3.strong)} 与 ${number(m3.correct)} 个。`],
      ['原因排序', `首因命中 ${m4.untimed} → ${m4.full} / ${m4.ordered}`,
        `去掉时序后与完整方法对比。简单先后规则命中 ${m4.simple} 个首因。看前两项对全部 ${m4.all} 条原因的覆盖，完整方法命中 ${m4.found} 条，简单规则命中 ${m4.simpleFound} 条。`],
      ['定向补查', `${m5.fixed} → ${m5.targeted} 次读取`,
        `与共用销量检查的固定顺序比较。${m5.cases} 例中 ${m5.fewer} 例少查、${m5.more} 例多查、${m5.same} 例持平。每例读取差的 95% 重采样区间为 [${m5.interval.join(', ')}]。`],
    ];
    const paragraph = (parent,tag,text) => {
      const item = document.createElement(tag);
      item.textContent = text;
      parent.append(item);
    };
    target.replaceChildren();
    if (!data.sourceCurrent) paragraph(target,'strong','部分结果对应旧版源码。请运行 npm run eval:extended 后刷新。');
    paragraph(target,'h3','合成实验 · 各项分母独立，不能相加');
    for (const [index, [title,value,description]] of comparisons.entries()) {
      const item = document.createElement('div');
      item.dataset.review = String(index+1);
      paragraph(item,'b','M'+(index+1)+'　'+title);
      paragraph(item,'strong',value);
      paragraph(item,'p',description);
      target.append(item);
    }
    paragraph(target,'h3','压力测试 · 已用于调试');
    const {ledger} = data;
    paragraph(target,'p',`件单量反例与库存缺报 · ${ledger.n} 个条件，核验前后正确决策 ${ledger.initial} → ${ledger.current}，错误强结论 ${ledger.previous} → ${ledger.unsafe}。仍有 ${ledger.remaining} 个可判断的案例被暂缓。代价为读取 ${ledger.beforeReads} → ${ledger.reads} 次。`);
    paragraph(target,'p',`同一批 ${shift.count} 个条件，首因或保留判断符合预期 ${shift.initialCorrect} → ${shift.currentCorrect}，错误强结论 ${shift.initialUnsafe} → ${shift.currentUnsafe}。其中 ${shift.ordered} 个存在先后顺序，首因命中 ${shift.first} 个，两项均按顺序识别 ${shift.both} 个。`);
    paragraph(target,'p',`另在 ${supply.count} 个库存、周期和转化条件下，加入同日库存核对、星期参照与断货前转化检查后，错误强结论从 ${supply.before} 次变为 ${supply.after} 次。`);
    paragraph(target,'h3','UCI Online Retail · 真实历史交易，无根因标签');
    paragraph(target,'p',`${uci.count} 个商品中 ${uci.threshold} 个达到降幅阈值。只提供销量，${uci.withheld} 个未确认原因，缺少依据却确认原因的有 ${uci.unjustified} 个。这组数据用于检查系统是否在证据不足时保留判断。`);
    const source = document.createElement('a');
    source.href='https://doi.org/10.24432/C5BW33';
    source.target='_blank';
    source.rel='noopener noreferrer';
    source.textContent='来源　Chen, D. (2015) · 按日汇总 · CC BY 4.0';
    target.append(source);
  } catch {
    target.textContent='复核记录不完整或版本不匹配。请在项目目录运行 npm run eval:extended，再重新展开。';
  } finally { delete target.dataset.busy; }
});

async function loadMockComparison() {
  const board = $('#mock-comparison');
  try {
    const data = await fetchJson('/api/evaluations/mock-v1');
    if (data.synthetic !== true || data.datasetVersion !== 'mock-v1' || data.split !== 'evaluation') {
      throw new Error('Unexpected evaluation source');
    }
    const rows = comparisonRows(data);
    const total = (split) => Object.values(split).reduce((sum, count) => sum + count, 0);
    const { evaluation, development } = data.counts;
    board.innerHTML = `
      <p class="mock-intro">合成评测 <b>${number(total(evaluation))} 例</b> · 另有开发 ${number(total(development))} 例 · M4 与 M5 共用 ${number(evaluation.commerce)} 个经营案例，计数一次</p>
      ${data.sourceCurrent ? '' : '<p class="mock-warning">评分对应旧版源码，请运行 npm run mock:score 后刷新。</p>'}
      <div class="mock-matrix">
        <div class="mock-columns mock-labels" aria-hidden="true">
          <span>选择模块查看细节</span><span>评测指标与对照方法</span>
          <span>对照</span><span>完整方法</span><span>变化量</span>
        </div>
        ${rows.map((row, i) => `
          <button type="button" class="mock-columns mock-row" data-mock-module="${i+1}"
                  aria-pressed="${i === 0}" aria-controls="mock-detail">
            <span class="mock-name"><b>M${i+1}</b><span>${escapeHtml(row.title)}<small>${escapeHtml(moduleOwners['module'+(i+1)])}</small></span></span>
            <span class="mock-metric">${escapeHtml(row.metric)}<small>${escapeHtml(row.baseline)}</small></span>
            <span class="mock-value"><span>对照</span>${escapeHtml(row.before)}</span>
            <span class="mock-value mock-full"><span>完整方法</span>${escapeHtml(row.after)}</span>
            <span class="mock-change"><span>变化量</span>${escapeHtml(row.delta)}</span>
          </button>`).join('')}
      </div>
      <div id="mock-detail" aria-live="polite"></div>
      <p class="mock-meta">同一输入配对比较 · 标签由脚本生成，尚无独立店铺验证 <span>种子 ${escapeHtml(data.seed)} · 评分源码 ${escapeHtml(data.sourceSha256.slice(0, 10))}</span></p>`;
    const buttons = board.querySelectorAll('[data-mock-module]');
    const showDetail = (i) => {
      selectReplay(i);
      buttons.forEach((button, j) => button.setAttribute('aria-pressed', String(i === j)));
      $('#mock-detail').innerHTML = `
        <div><b>M${i+1} · 怎么改</b><p>${escapeHtml(rows[i].method)}</p></div>
        <div><b>对照发现与局限</b><p>${escapeHtml(rows[i].check)}</p></div>`;
    };
    buttons.forEach((button, i) => button.addEventListener('click', () => showDetail(i)));
    showDetail(0);
  } catch {
    board.innerHTML = '<p class="mock-warning">无法核对 mock-v1 结果。请检查本地服务并运行 npm run mock:score 后刷新。下方保留独立的回归实验。</p>';
  }
}

function renderEvaluations(data, fallback) {
  const modules = Array.isArray(data?.modules) ? data.modules : [];
  const cases = Array.isArray(data?.cases) ? data.cases : [];
  $('#evaluation-source').className = `data-badge ${fallback ? 'demo' : ''}`;
  $('#evaluation-source').textContent = provenanceLabel(data, fallback, true);
  const dataset = data?.dataset;
  const datasetLabel = typeof dataset === 'string' ? dataset : dataset && typeof dataset === 'object'
    ? `合成 ${number(dataset.holdout)} / ${number(dataset.total)} 例`
    : data?.datasetName || (data?.provenance === 'not-run' ? '评测尚未运行' : data?.synthetic ? '合成测试集' : '未提供');
  const splitLabel = data?.split || (dataset && typeof dataset === 'object'
    ? `开发 ${number(dataset.development)} / 固定评测 ${number(dataset.holdout)}（已用于调试）` : '请查阅实验说明');
  const facts = [
    ['数据集', datasetLabel],
    ['案例数', data?.sampleSize ?? cases.length],
    ['划分', splitLabel],
    ['运行时间', data?.generatedAt ? new Date(data.generatedAt).toLocaleString('zh-CN') : '未运行 / 未提供'],
  ];
  if (data?.environment?.sourceSha256) facts.push(['源码摘要', String(data.environment.sourceSha256).slice(0, 12)]);
  $('#evaluation-meta').innerHTML = facts.map(([label, value]) => `<div class="meta-chip">${escapeHtml(label)}<strong>${escapeHtml(value)}</strong></div>`).join('');
  renderStress(data?.stress);
  renderModuleTable(modules);
  renderModuleSelector(modules);
  renderMethodology(data, fallback);
  renderCases(cases);
  $('#case-export').hidden = fallback || data?.provenance === 'not-run' || cases.length === 0;
}

function moduleNumber(module, index) {
  const raw = String(module?.id || module?.moduleId || index + 1);
  return raw.replace(/^module/i, '');
}
function primaryMetric(module) {
  const metric = Array.isArray(module?.metrics) ? module.metrics[0] : null;
  if (!metric) return null;
  if (metric.ablation !== undefined && metric.ablation !== null) return metric;
  const ablations = module?.ablations || {};
  const id = String(module?.id || module?.moduleId || '').toLowerCase();
  const mapping = {
    module1: [ablations.parallelFifoLocalRepair?.meanVirtualMs ?? ablations.parallelFifoFullRerun?.meanVirtualMs, '并行 FIFO + 局部修复'],
    module2: [ablations.densityAwareFifo?.keyEvidenceRecallPct, '密度估计 + FIFO'],
    module3: [ablations.noBusinessRisk?.accuracyPct ?? ablations.withoutBusinessRisk?.policyAccuracyPct ?? ablations.noBusinessRiskAccuracyPct, '去除业务风险判断'],
    module4: [ablations.noCounterEvidenceTop1, '去除反对证据'],
    module5: [ablations.fullDataNoVerificationDecisionCorrect ?? ablations.fixedOrderDecisionCorrect, '去除结论核验'],
  };
  const [ablation, label] = mapping[id] || [undefined, '关键消融'];
  return { ...metric, ablation, ablationLabel: metric.ablationLabel || label };
}
function metricLabel(metric) { return metricNames[metric?.name] || textOrDash(metric?.name || metric?.key); }
function metricValue(metric, field) {
  const value = metric?.[field];
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const scaled = metric?.unit === 'ratio' || metric?.unit === '%' && metric?.scale === 'fraction' ? Number(value) * 100 : Number(value);
  const unit = {
    ratio: '%', 'virtual-ms': ' 虚拟 ms', executions: ' 次',
    scenarios: ' 个场景', calls: ' 次', queries: ' 次',
  }[metric?.unit] || metric?.unit || '';
  return `${number(scaled, Number.isInteger(scaled) ? 0 : 2)}${unit}`;
}
function direction(metric) { return metric?.better === 'lower' || metric?.direction === 'lower' ? 'lower' : 'higher'; }
function improvement(metric) {
  if (!Number.isFinite(Number(metric?.baseline)) || !Number.isFinite(Number(metric?.full))) return null;
  const baseline = Number(metric.baseline), full = Number(metric.full);
  const difference = direction(metric) === 'lower' ? baseline - full : full - baseline;
  if (metric?.unit === 'ratio' || metric?.unit === '%') {
    const percentagePoints = difference * (metric.unit === 'ratio' ? 100 : 1);
    return `${percentagePoints >= 0 ? '+' : ''}${number(percentagePoints, 2)} 个百分点`;
  }
  if (baseline === 0) return difference === 0 ? '0' : '—';
  return `${difference >= 0 ? '+' : ''}${number(difference / Math.abs(baseline) * 100, 1)}%`;
}

function renderModuleTable(modules) {
  $('#module-rows').innerHTML = modules.length ? modules.map((module, index) => {
    const metric = primaryMetric(module);
    const ablation = metric?.ablation === null || metric?.ablation === undefined ? '未提供' : metricValue(metric, 'ablation');
    const delta = improvement(metric);
    return `<tr><td><strong>模块 ${escapeHtml(moduleNumber(module, index))} · ${escapeHtml(module.name || '未命名模块')}</strong><small>${escapeHtml(module.owner || moduleOwners[module.id] || '负责人未提供')} · n=${escapeHtml(module.sampleCount ?? '—')}</small></td><td class="metric-name">${escapeHtml(metricLabel(metric))}<br><small>${direction(metric) === 'lower' ? '越低越好' : '越高越好'}</small></td><td>${escapeHtml(metricValue(metric, 'baseline'))}</td><td><span class="full-value">${escapeHtml(metricValue(metric, 'full'))}</span></td><td>${escapeHtml(ablation)}<br><small>${escapeHtml(metric?.ablationLabel || '关键消融')}</small></td><td class="${delta && delta.startsWith('+') ? 'delta-positive' : 'delta-neutral'}">${escapeHtml(delta || '—')}</td></tr>`;
  }).join('') : '<tr><td colspan="6">暂无实验指标。请运行评测后刷新页面。</td></tr>';
}

function renderModuleSelector(modules) {
  const selector = $('#module-select');
  selector.innerHTML = modules.map((module, index) => `<option value="${index}">模块 ${escapeHtml(moduleNumber(module, index))} · ${escapeHtml(module.name || '未命名')}</option>`).join('');
  const update = () => renderModuleChart(modules[Number(selector.value)]);
  selector.addEventListener('change', update);
  update();
}

function renderModuleChart(module) {
  const metric = primaryMetric(module);
  const chart = $('#module-chart');
  if (!metric) { chart.innerHTML = '<div class="muted-empty">暂无可比较的指标。</div>'; return; }
  const entries = [
    ['普通基线', metric.baseline, 'baseline'], ['完整方法', metric.full, 'full'],
    [metric.ablationLabel || '关键消融', metric.ablation, 'ablation'],
  ];
  const max = Math.max(1, ...entries.map(([, value]) => Number(value) || 0));
  const bootstrap = module?.details?.pairedBootstrap95Difference;
  const interval = Array.isArray(bootstrap) && bootstrap.length === 2
    ? ` 成对重采样 95% 差值区间：${number(Number(bootstrap[0]) * 100, 1)} 至 ${number(Number(bootstrap[1]) * 100, 1)} 个百分点。` : '';
  const caveat = module?.id === 'module4' && metric.ablation === metric.full
    ? '主集该项消融与完整方法同分，不能据此声称准确率收益；请看上方压力检查中的候选分数变化。' : '';
  chart.innerHTML = `<div>${entries.map(([label, value, kind]) => `<div class="bar-row ${kind}"><span>${escapeHtml(label)}</span><div class="bar-track"><div class="bar-fill" style="width:${Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Number(value) / max * 100)) : 0}%"></div></div><strong>${escapeHtml(metricValue(metric, kind === 'baseline' ? 'baseline' : kind === 'full' ? 'full' : 'ablation'))}</strong></div>`).join('')}</div><div class="module-chart-note">${escapeHtml(metricLabel(metric))} · ${direction(metric) === 'lower' ? '越低越好' : '越高越好'}；n=${escapeHtml(module.sampleCount ?? '—')}。${escapeHtml(caveat || '消融移除一项关键机制；缺失值不会推算。')}${escapeHtml(interval)}</div>`;
}

function renderMethodology(data, fallback) {
  const methods = [
    '固定合成案例与预设标签，记录每类场景和失败案例的原始计数。',
    '同一模块的基线、完整方法和消融共享输入、工具响应与评价规则。',
    '评测方案记录主要指标，并核对数据泄漏、重复案例与指标定义。',
    '分别报告合成案例和真实业务数据，不把界面演示值当实验结果。',
  ];
  if (data?.synthetic && !fallback) methods.push('当前使用项目内合成案例，尚无独立人工标注；不能外推到真实店铺表现。');
  $('#methodology-list').innerHTML = methods.map((item) => `<li>${escapeHtml(item)}</li>`).join('') +
    (data?.provenance === 'unavailable' ? '<li>实验数据暂不可用，请检查本地服务。</li>' : fallback ? '<li>当前加载的是本地界面演示文件，尚未执行程序评测。</li>' : '');
}

function renderStress(stress) {
  const panel = $('#stress-panel');
  if (!stress || !Array.isArray(stress.cases)) { panel.hidden = true; return; }
  panel.hidden = false;
  const passed = stress.cases.filter(item => item.pass).length;
  const total = stress.cases.length;
  const reported = stress.sampleCount === total && Math.abs(Number(stress.passRate) - passed / Math.max(1, total) * 100) < 0.011;
  $('#stress-summary').innerHTML = `${passed} / ${total}<small>机制检查通过 · ${escapeHtml(number(passed / Math.max(1, total) * 100, 2))}%</small>`;
  const failures = stress.cases.filter(item => !item.pass);
  $('#stress-failures').innerHTML = `${reported ? '' : '<div class="stress-failure"><strong>结果文件自检异常</strong>报告中的样本数或通过率与逐例记录不一致，请重新运行评测。</div>'}${failures.length ? failures.map((item) => `<div class="stress-failure"><strong>待处理 · ${escapeHtml(item.id)}</strong>预期：${escapeHtml(item.expected)}<br>实际：${escapeHtml(item.actual)}<br>${escapeHtml(item.note)}</div>`).join('') : '<div class="stress-all-pass">本轮固定压力检查全部通过；该通过率仍不代表真实业务准确率。</div>'}`;
}

let allCases = [];
function renderCases(cases) {
  allCases = cases;
  $('#case-search').addEventListener('input', updateCaseRows);
  $('#case-filter').addEventListener('change', updateCaseRows);
  updateCaseRows();
}
function caseStatus(item) {
  if (resultNames[item.status]) return item.status;
  if (item.fullCorrect !== undefined && item.fullCorrect !== null) return Number(item.fullCorrect) === 1 ? 'correct' : 'incorrect';
  if (item.predictedCause === null || item.predictedCause === undefined) return 'abstained';
  return item.predictedCause === item.goldCause ? 'correct' : 'incorrect';
}
function updateCaseRows() {
  const search = $('#case-search').value.trim().toLowerCase();
  const filter = $('#case-filter').value;
  const filtered = allCases.filter((item) => (filter === 'all' || filter === 'abstained' && !['supported', undefined].includes(item.fullStatus || item.verification) || caseStatus(item) === filter) && `${item.caseId || ''} ${item.skuId || ''} ${item.scenario || ''}`.toLowerCase().includes(search));
  $('#case-count').textContent = `${filtered.length} / ${allCases.length} 例`;
  $('#case-rows').innerHTML = filtered.map((item) => {
    const status = caseStatus(item);
    const verification = item.fullStatus || (typeof item.verification === 'object' ? item.verification.status : item.verification);
    const gold = Array.isArray(item.gold) ? item.gold.length ? item.gold.map(causeName).join('、') : '无可确认原因' : causeName(item.goldCause || item.gold);
    const predicted = item.fullCause || item.predictedCause;
    const finalAnswer = verification && verification !== 'supported'
      ? `保留判断${predicted ? `（候选：${causeName(predicted)}）` : ''}` : predicted ? causeName(predicted) : '未下结论';
    return `<tr><td><strong>${escapeHtml(item.caseId || '—')}</strong><small>${escapeHtml(item.skuId || 'SKU 未单列')}</small></td><td>${escapeHtml(scenarioNames[item.scenario] || item.scenario || '—')}</td><td>${escapeHtml(gold)}</td><td>${escapeHtml(finalAnswer)}</td><td><span class="result-label ${status}">${escapeHtml(resultNames[status])}</span><br><small>${escapeHtml(verificationNames[verification] || verification || '')}</small></td><td>${escapeHtml(number(item.fullQueries ?? item.queryCount ?? item.extraQueries))}</td></tr>`;
  }).join('');
  $('#case-empty').hidden = filtered.length > 0;
}

function setImportStatus(message, tone = '') {
  const status = $('#import-status');
  status.className = `import-status ${tone}`;
  status.textContent = message;
}

function activateView() {
  const target = location.hash.slice(1);
  const experiments = target === 'experiments' || target === 'cases' || target==='mock-comparison';
  if(experiments)ensureExperiments();
  const evidenceLink = /^evidence\/(run-[0-9a-f-]{36})\/([^/]+)(?:\/(\d{4}-\d\d-\d\d))?$/.exec(target);
  const workbench = evidenceLink || ['workbench', 'workflow', 'history', 'json-upload', 'result-overview', 'diagnosis', 'sources'].includes(target);
  const view = experiments ? 'experiments' : workbench ? 'workbench' : 'assistant';
  $('#view-assistant').hidden = view !== 'assistant';
  if(view==='assistant')renderAssistantEntry();
  else pairPicker.dismiss();
  $('#view-workbench').hidden = view !== 'workbench';
  $('#view-experiments').hidden = view !== 'experiments';
  $('#breadcrumb-current').textContent = view === 'assistant' ? '智能问答'
    : view === 'workbench' ? '数据与诊断' : '算法实验';
  document.querySelectorAll('.side-nav [data-view]').forEach((link) => {
    const selected = link.dataset.view === view;
    link.classList.toggle('active', selected);
    if (selected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  const returning=view==='assistant'&&(!target||target==='assistant')&&
    $('#back-to-answer')&&currentCitation(citationReturn)?citationReturn:null;
  $('#back-to-answer')?.remove();
  if(!evidenceLink||citationReturn?.hash!==location.hash)citationReturn=null;
  if(returning){
    requestAnimationFrame(()=>{
      if((!location.hash||location.hash==='#assistant')&&currentCitation(returning))focusCitation(returning.item);
    });
    return;
  }
  if(target==='json-upload') $('#json-upload').open=true;
  if (evidenceLink) {
    const runId = evidenceLink[1];
    if (runId !== currentView.activeRunId) {
      openHistoryRun(runId);
      return;
    }
    if($('#diagnosis').hidden)return;
    const details = document.getElementById('evidence/'+runId+'/'+evidenceLink[2]);
    const notice=$('#citation-notice');
    notice.hidden=true;
    if (details && details.closest('#evidence-list') && evidenceReaders.has(details)) {
      details.open = true;
      evidenceReaders.get(details)(evidenceLink[3]);
      showAnswerReturn(details);
      details.querySelector('summary').focus();
      details.scrollIntoView({ block: 'start', behavior: 'instant' });
    }else{
      notice.hidden=false;
      notice.textContent='在当前报告中未找到这条引用，请从下方重新选择证据。';
      notice.focus({preventScroll:true});
      notice.scrollIntoView({block:'center',behavior:'instant'});
    }
  } else if (target && !['assistant', 'workbench', 'experiments'].includes(target)) {
    requestAnimationFrame(() => document.getElementById(target)?.scrollIntoView());
  } else if (target) {
    requestAnimationFrame(() => window.scrollTo(0, 0));
  }
}

function datasetDeclaration(dataset) {
  const synthetic = dataset?.synthetic === true ? '是（上传者声明）'
    : dataset?.synthetic === false ? '否（上传者声明，未核验）' : '未声明';
  return `来源：${dataset?.provenance || '未声明'}；合成数据：${synthetic}。系统不验证来源真实性。`;
}

function canShareFile(){
  return ['csv','json'].includes(currentView.datasetKind);
}
function showSubmissionScope(){
  const pending=pendingReceipt(currentView.validation?.inputVersion);
  const primary=$('#run-button');
  if(!currentView.submitting&&!['queued','running'].includes(currentView.activeStatus)){
    if(pending)primary.textContent='重试核对原任务';
    else if(primary.textContent==='重试核对原任务')primary.textContent='开始诊断';
  }
  $('#reuse-preference').hidden=pending||!canShareFile()||!currentView.validation||currentView.submitting||
    !!currentView.activeRunId&&!currentView.activeRunFromHistory;

  const box=$('#submit-scope');
  box.replaceChildren();
  const {validation,dataset,activeRunFromHistory,activeVersion}=currentView;
  box.hidden=!validation;
  if(!validation)return;
  const scope=validation.scope;
  function add(tag,content,cls=''){
    const item=document.createElement(tag);
    item.className=cls;item.textContent=content;box.append(item);
  }
  const origin=publicSnapshot(validation)?'UCI 公开汇总':dataset.synthetic===true?'合成数据':
    dataset.synthetic===false?'自述业务数据，未核验':'来源性质未声明';
  add('strong','已预检 · 门店 '+scope.storeId+' · 商品 '+scope.skuId);
  const range=w=>w.start+' 至 '+w.end;
  add('span','对照期 '+range(scope.baselineWindow)+'  /  异常期 '+range(scope.anomalyWindow));
  add('span',origin+' · '+validation.observationCount+' 条观测 · 版本 '+validation.inputVersion.slice(0,10));
  const body=currentView.validatedBody;
  if(body&&body===currentView.datasetBody){
    const save=document.createElement('button');
    save.id='save-input';save.type='button';save.className='secondary-button';
    save.textContent='保存本次输入';
    const info=document.createElement('small');
    info.id='save-notice';
    info.textContent='包含上方预检的经营数据，不含后续补查。请妥善保管。';
    save.setAttribute('aria-describedby',info.id);
    save.addEventListener('click',async()=>{
      if(save.disabled)return;
      save.disabled=true;
      const same=()=>save.isConnected&&currentView.validation===validation&&
        currentView.validatedBody===body&&currentView.datasetBody===body;
      try{
        if(!same())return;
        const data=JSON.parse(body);
        if(fileIssue(data)||await browserVersion(data)!==validation.inputVersion)throw Error('Changed');
        if(!same())return;
        const address=URL.createObjectURL(new Blob([body],{type:'application/json'}));
        const link=document.createElement('a');
        link.href=address;
        link.download='diagnosis-input-'+validation.inputVersion.slice(0,12)+'.json';
        document.body.append(link);
        try{link.click()}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(address),1000)}
      }catch{
        if(same())info.textContent='无法核对输入版本，请重新预检后保存。';
      }finally{save.disabled=false}
    });
    const tools=document.createElement('div');
    tools.className='input-copy';
    tools.append(save,info);
    box.append(tools);
  }
  if(pending){
    add('span','此版本还有待核对的回执。重试只查原任务，不会再次发送报表。','history-warning');
    const locate=document.createElement('button');
    locate.id='find-receipt';locate.type='button';locate.className='secondary-button';
    locate.textContent='定位这条回执';
    locate.setAttribute('aria-controls','pending-receipts');
    locate.addEventListener('click',()=>locateReminder(validation.inputVersion));
    box.append(locate);
  }
  if(activeRunFromHistory&&activeVersion!==validation.inputVersion){
    add('span','正在查看另一份历史任务。再次启动会分析上方已预检的数据。','history-warning');
  }
}

function clearApproval(){
  currentView.validation=null;
  currentView.validatedBody=null;
  $('#run-button').disabled=true;
  showSubmissionScope();
}

// Follow an uploaded diagnosis only while the user is still waiting for it.
// Neither a different selection nor a long-running request can steal focus.
let waitingForUpload=null;
function stopFollowing(){
  waitingForUpload?.abort();
  waitingForUpload=null;
}
function followUpload(){
  stopFollowing();
  if(!canShareFile()||$('#view-workbench').hidden||document.hidden)return;
  const listener=new AbortController();
  waitingForUpload=listener;
  for(const name of ['keydown','pointerdown','wheel','touchmove','input','focusin','hashchange','visibilitychange']){
    window.addEventListener(name,stopFollowing,{signal:listener.signal,capture:true,passive:true,once:true});
  }
}
function resetResult() {
  renderReadTrail($('#read-trail'),null);
  $('#path-detail').replaceChildren();
  $('#module-path').replaceChildren();
  delete $('#module-path').dataset.owner;
  renderSalesMix($('#sales-mix'),null);
  renderVisitorSheet($('#visitor-sheet'),null);
  stopFollowing();
  $('#run-identity').hidden=true;
  $('#run-identity').open=false;
  $('#run-identity-id').textContent='';
  $('#run-identity-version').textContent='';
  renderReview(null);
  currentView.expectedParent=null;
  currentView.publication=null;
  $('#revision-recover').hidden=true;
  $('#revision-recover').onclick=null;
  currentView.revisionJump=null;
  currentView.runSelection++;
  launchError='';
  currentView.pollEpoch++;
  currentView.activeVersion=null;
  currentView.submitting=false;
  currentView.activeStatus=null;
  currentView.sharedDecision=null;
  currentView.joined=null;
  $('#shared-cancel').hidden=true;
  $('#shared-stop').disabled=false;
  $('#shared-keep').disabled=false;
  $('#reuse-note').hidden=true;
  $('#reuse-note').textContent='';
  $('#run-timing').hidden=true;
  $('#run-cancel').hidden=true;
  $('#run-cancel').disabled=false;
  $('#result-download').removeAttribute('href');
  $('#result-brief').removeAttribute('href');
  showStep(currentView.validation?3:currentView.datasetBody?2:1);
  currentView.demoRunId = null;
  $('#demo-feedback').textContent = '不需要准备文件，可以先看一份示例。';
  currentView.dashboard = null;
  currentView.importedFile = null;
  currentView.activeRunId = null;
  currentView.activeRunFromHistory = false;
  showSubmissionScope();
  clearTimeout(currentView.pollTimer);
  setChatContext(null);
  $('#result-overview').hidden = true;
  renderOnsetReview($('#onset-review'),null);
  delete $('#result-overview').dataset.outcome;
  $('#diagnosis').hidden = true;
  $('#sources').hidden = true;
  $('#result-empty').hidden = false;
  $('#result-empty').querySelector('p').textContent = '完成诊断或选择近期任务后，这里将显示证据与经营建议。';
  $('#jump-result').hidden = true;
  $('#report-link').hidden = true;
  $('#report-link').removeAttribute('href');
  $('#run-refresh').hidden = true;
  $('#run-error').hidden = true;
  $('#run-status').textContent = '待完成数据预检。';
  $('#run-progress').innerHTML = '<li>等待提交</li><li>排队与执行</li><li>复核结论</li>';
  $('#provenance-banner').textContent = '当前尚无诊断结论。来源和合成标记属于上传者声明，系统不会自动核实。';
}

function leaveOtherCitation(runId) {
  if(location.hash.startsWith('#evidence/')&&!location.hash.startsWith('#evidence/'+runId+'/')){
    history.replaceState(history.state,'','#workbench');
  }
}
function openHistoryRun(runId,version,jump=false,from=null,confirmed=null) {
  leaveOtherCitation(runId);
  resetResult();
  if(jump)currentView.revisionJump=runId;
  if(from)currentView.expectedParent=revisionAnchor(from);
  currentView.activeRunId = runId;
  currentView.activeRunFromHistory = true;
  currentView.activeVersion=version??currentView.history?.runs.find(row=>row.runId===runId)?.inputVersion??null;
  showSubmissionScope();
  $('#run-status').textContent = '正在读取任务 ' + runId + '……';
  $('#run-progress').replaceChildren();
  $('#run-refresh').hidden = false;
  $('#run-button').disabled = !currentView.validation;
  $('#run-button').textContent = currentView.validation ? '诊断已选数据' : '开始诊断';
  renderAssistantEntry();
  return pollRun(runId,confirmed);
}

function setDataset(dataset, name, isExample = false, kind = 'json') {
  if (!dataset || typeof dataset !== 'object' || !dataset.diagnosisCase || !Array.isArray(dataset.observations)) {
    throw new Error('文件需要包含 diagnosisCase 对象及 observations 数组。');
  }
  const body = JSON.stringify(dataset);
  if (new Blob([body]).size > 1024 * 1024) throw new Error('JSON 请求超过 1 MiB，请缩小后重试。');
  currentView.dataset = dataset;
  currentView.datasetBody = body;
  currentView.datasetName = name;
  currentView.datasetKind = isExample ? 'example' : kind;
  $('#reuse-existing').checked=true;
  currentView.datasetVersion++;
  clearApproval();
  $('#dataset-summary').className = 'dataset-summary';
  $('#dataset-summary').innerHTML = `<strong>${escapeHtml(name)}</strong><span>${escapeHtml(number(dataset.observations.length))} 条观测记录 · 门店 ${escapeHtml(dataset.diagnosisCase.storeId)} · SKU ${escapeHtml(dataset.diagnosisCase.skuId)}</span>${isExample ? '<span class="data-badge demo">内置合成示例 · 非真实业务</span>' : kind === 'csv' ? '<span class="data-badge demo">CSV 来源由上传者声明，未核验</span>' : ''}`;
  $('#dataset-declaration').textContent = datasetDeclaration(dataset);
  $('#validation-summary').className = 'validation-summary';
  $('#validation-summary').textContent = '正在请求本地服务预检数据……';
  $('#validation-metrics').innerHTML = '';
  $('#run-button').disabled = true;
  $('#run-button').textContent = '开始诊断';
  $('#validate-button').disabled = false;
  setImportStatus(`${name} 已载入，正在预检。${isExample ? '此数据是合成示例，不能视为真实经营数据。' : '来源声明尚未经核验。'}`);
  resetResult();
  return validateDataset(currentView.datasetVersion);
}

async function postDataset(path, body, headers={}) {
  return fetchJson(path, {
    method: 'POST', headers: { 'content-type': 'application/json',...headers }, body,
  }, 15_000);
}

function renderValidation(data) {
  showIntake($('#validation-summary'),$('#validation-metrics'),data,businessMetricNames,windowLabel);
}

async function validateDataset(version = currentView.datasetVersion) {
  if (!currentView.datasetBody) return;
  const epoch=++currentView.preflightEpoch;
  clearApproval();
  const body=currentView.datasetBody;
  showStep(2);
  $('#validate-button').disabled = true;
  $('#run-button').disabled = true;
  $('#validation-summary').textContent = '正在预检数据结构、覆盖率与冲突……';
  try {
    const result = await postDataset('/api/datasets/validate', currentView.datasetBody);
    if (version !== currentView.datasetVersion || epoch!==currentView.preflightEpoch) return;
    if (!result?.valid || !/^[a-f0-9]{64}$/.test(result.inputVersion) || !Array.isArray(result.metrics)) throw new Error('预检响应格式不完整。');
    if(currentView.datasetKind==='public-sample'&&!publicSnapshot(result)){
      $('#validation-summary').textContent='公开样例版本不匹配，已停止提交。请重新载入。';
      $('#validation-metrics').replaceChildren();
      setImportStatus('公开样例版本不匹配，无法作为内置样例运行。','error');
      return;
    }
    const consistent=await preflightMatches(JSON.parse(body),result);
    if (version !== currentView.datasetVersion || epoch!==currentView.preflightEpoch || currentView.datasetBody!==body) return;
    if(!consistent){
      const warning='预检范围或输入版本不一致，已停止提交。请重新预检。';
      $('#validation-summary').className='validation-summary error';
      $('#validation-summary').textContent=warning;
      $('#validation-metrics').replaceChildren();
      setImportStatus(warning,'error');
      if(currentView.datasetKind==='csv')setCsvStatus(warning,'error');
      return;
    }
    renderValidation(result);
    currentView.validation=result;
    currentView.validatedBody=body;
    showSubmissionScope();
    showStep(3);
    $('#run-button').disabled = currentView.submitting || ['queued','running'].includes(currentView.activeStatus);
    if(pendingReceipt(result.inputVersion))$('#run-button').textContent='重试核对原任务';
    else if (retryOriginal()) $('#run-button').textContent = '重新核对原任务';
    else if (currentView.activeRunFromHistory) $('#run-button').textContent = '诊断已选数据';
    setImportStatus(publicSnapshot(result)?'与内置 UCI 公开汇总一致。仅分析有成交的日期，缺日不补零。':
      '数据预检通过，可以发起只读诊断。缺失或冲突记录仍会在结果中提示。', 'success');
    if (currentView.datasetKind === 'csv') setCsvStatus(pendingReceipt(result.inputVersion)?
      '此份 CSV 已有待核对的回执，点击“重试核对原任务”可查看受理情况。':'CSV 已转换，服务端预检通过。可点击“开始诊断”；来源与数据性质仍未独立核验。', 'success');
  } catch (error) {
    if (version !== currentView.datasetVersion || epoch!==currentView.preflightEpoch) return;
    clearApproval();
    $('#validation-summary').className = 'validation-summary error';
    $('#validation-summary').textContent = '预检失败。'+intakeMessage(error)+requestReference(error);
    $('#validation-metrics').innerHTML = '';
    setImportStatus('数据尚未通过预检，诊断按钮保持禁用。修正文件或点击“重新预检”。', 'error');
    if (currentView.datasetKind === 'csv') setCsvStatus('CSV 已转换，服务端预检失败。'+intakeMessage(error), 'error');
  } finally {
    if (version === currentView.datasetVersion && epoch===currentView.preflightEpoch) $('#validate-button').disabled = false;
  }
}

function runStatusLabel(status) {
  return { queued: '排队中', running: '正在诊断', completed: '诊断完成', failed: '诊断失败', cancelled:'已取消' }[status] || '状态未知';
}

function renderRunState(run) {
  renderReadTrail($('#read-trail'),run);
  renderSalesMix($('#sales-mix'),isDashboardPayload(run?.dashboard)?run:null);
  renderVisitorSheet($('#visitor-sheet'),isDashboardPayload(run?.dashboard)?run:null);
  const status = run?.status;
  const label = runStatusLabel(status);
  currentView.activeStatus=status;
  const original=status==='failed'||status==='cancelled'?renderReview.recover(run):null;
  $('#revision-recover').hidden=!original;
  $('#revision-recover').onclick=original?()=>openHistoryRun(original.runId,original.inputVersion,true):null;
  showStep(status==='completed'?4:3);
  const busy=status==='queued'||status==='running';
  const follow=!!waitingForUpload&&status==='completed'&&!document.hidden&&!$('#view-workbench').hidden;
  if(!busy){stopFollowing();currentView.sharedDecision=null;}
  $('#shared-cancel').hidden=currentView.sharedDecision!==run.runId;
  $('#run-cancel').hidden=!busy||!$('#shared-cancel').hidden;
  const reuseNote=$('#reuse-note');
  reuseNote.hidden=!(run.shared||currentView.joined)||['failed','cancelled'].includes(status);
  reuseNote.textContent=currentView.joined==='report'?'已打开同版报告，没有重新执行。点击“再次诊断”可创建新任务。':
    currentView.joined==='active'?'已加入相同版本的诊断，多个窗口共用这一份任务。':
    currentView.joined==='retry'?'已找回同一次提交，没有重复执行。':
    busy?'这一份诊断由多个提交共用，取消时会提示确认。':'这一份报告由多个提交共用。';
  $('#run-timing').hidden=!run.progress;
  $('#run-timing').textContent=renderTiming(run);
  $('#run-button').disabled = busy || !currentView.validation;
  $('#run-status').innerHTML = `<strong>${escapeHtml(label)}</strong><span>门店 ${escapeHtml(run.storeId)} · SKU ${escapeHtml(run.skuId)} · ${escapeHtml(run.createdAt ? new Date(run.createdAt).toLocaleString('zh-CN') : '时间未知')}</span>`;
  $('#run-identity').hidden=false;
  $('#run-identity-id').textContent=run.runId;
  $('#run-identity-version').textContent=run.inputVersion;
  const progress=[
    ['done','数据已提交'],
    status==='queued'?['current','等待执行']:status==='running'?['current','读取数据并分析']:
      status==='failed'?['failed','任务中断']:status==='cancelled'?['','已取消']:['done','分析完成'],
    status==='completed'?['done','结果可复核']:['',busy?'等待结论':'未生成报告'],
  ];
  $('#run-progress').replaceChildren(...progress.map(([kind,detail])=>{
    const item=document.createElement('li');
    item.className=kind;item.textContent=detail;
    if(kind==='current')item.setAttribute('aria-current','step');
    return item;
  }));
  $('#run-refresh').hidden = false;
  $('#run-error').hidden = status !== 'failed';
  if(status==='cancelled'){
    $('#demo-feedback').textContent='任务已取消。可以再次运行或切换数据。';
    currentView.demoRunId=null;
  }
  if (status === 'failed') {
    $('#run-error').textContent = taskError(run);
    if (currentView.demoRunId === run.runId) {
      $('#demo-feedback').textContent = $('#run-error').textContent;
      currentView.demoRunId = null;
    }
  }
  if (status !== 'completed') {
    currentView.dashboard = null;
    setChatContext(null);
    $('#result-overview').hidden = true;
    $('#diagnosis').hidden = true;
    $('#sources').hidden = true;
    $('#result-empty').hidden = false;
    $('#result-empty').querySelector('p').textContent = status==='cancelled'?'已取消本次任务。未生成报告。':status === 'failed'
      ? '本次任务未生成诊断结论。请先查看诊断任务中的提示。'
      : '任务仍在执行。完成后将显示趋势、原因、证据和建议。';
    $('#jump-result').hidden = true;
    $('#report-link').hidden = true;
    $('#provenance-banner').textContent = '当前任务尚无可复核的诊断结论；来源信息以提交时的用户声明为准。';
  }
  if (status === 'completed' && isDashboardPayload(run.dashboard)) {
    currentView.dashboard = run.dashboard;
    const recovered=run.integrity?.recovered;
    $('#batch-note').hidden=!recovered;
    $('#batch-note').textContent=recovered?'发现 '+recovered+' 项指标的返回内容不一致，已从原始快照重新读取并核对一致。':'';
    setChatContext(run.runId, run.dashboard,run.report?.revision,run.report?.observations);
    renderDashboard(run.dashboard, false, run.report?.observations);
    $('#next-step').replaceChildren();
    const lead=document.createElement('strong');
    lead.textContent='建议先做';
    $('#next-step').append(lead,document.createTextNode(run.dashboard.run.recommendation||'请先检查数据质量。'));
    renderReview(run);
    linkReviewSlot($('#review-panel'),$('#event-sequence'),run,businessMetricNames);
    renderResultProvenance(run.dashboard);
    $('#result-empty').hidden = true;
    $('#result-overview').hidden = false;
    $('#diagnosis').hidden = false;
    $('#sources').hidden = false;
    $('#jump-result').hidden = false;
    $('#report-link').hidden = false;
    $('#report-link').href = `/api/runs/${encodeURIComponent(run.runId)}/report`;
    $('#result-download').href=$('#report-link').href;
    $('#result-brief').href='/api/runs/'+encodeURIComponent(run.runId)+'/brief';
    if (location.hash.startsWith('#evidence/' + run.runId + '/')) activateView();
    else if(follow||currentView.revisionJump===run.runId){
      currentView.revisionJump=null;
      if(!$('#view-workbench').hidden){
        $('#result-overview').focus({preventScroll:true});
        $('#result-overview').scrollIntoView({behavior:'instant',block:'start'});
      }
    }
    else if (currentView.demoRunId === run.runId) {
      currentView.demoRunId = null;
      $('#demo-feedback').textContent = '示例诊断完成，可切换数据后重新运行。';
      if (!$('#view-workbench').hidden) {
        $('#result-overview').focus({ preventScroll: true });
        $('#result-overview').scrollIntoView({ behavior: 'instant', block: 'start' });
      }
    }
  } else if (status === 'completed') {
    currentView.dashboard = null;
    setChatContext(null);
    $('#result-overview').hidden = true;
    $('#diagnosis').hidden = true;
    $('#sources').hidden = true;
    $('#result-empty').hidden = false;
    $('#result-empty').querySelector('p').textContent = '服务返回的结果格式不完整，暂不显示诊断图表。请刷新任务状态。';
    $('#jump-result').hidden = true;
    $('#report-link').hidden = true;
    $('#run-error').hidden = false;
    $('#run-error').textContent = '任务已完成，但结果格式不完整。请刷新状态或检查服务。';
  }
}

function retryOriginal(){
  return currentView.activeStatus==='isolated'&&currentView.activeRunId&&currentView.activeVersion&&
    currentView.validation?.inputVersion===currentView.activeVersion;
}

function isolateResponse(){
  const {activeRunId,activeVersion,expectedParent,publication,activeRunFromHistory,revisionJump,
    demoRunId,joined,importedFile}=currentView;
  resetResult();
  // Preserve the original receipt and proof requirements across failures, including history jumps.
  Object.assign(currentView,{activeRunId,activeVersion,expectedParent,publication,activeRunFromHistory,
    revisionJump,demoRunId,joined,importedFile,activeStatus:'isolated'});
  showSubmissionScope();
  showStep(3);
  $('#run-status').textContent='任务已受理，报告待核对。';
  $('#run-progress').replaceChildren();
  $('#run-refresh').hidden=false;
  const error='任务或报告的数据范围不一致，或执行记录与报告不一致，已隔离本次响应。请刷新原任务，无需重复提交。';
  $('#run-error').hidden=false;
  $('#run-error').textContent=error;
  $('#result-empty p').textContent='核对通过后才会显示趋势和建议。请先刷新原任务。';
  if(demoRunId===activeRunId)$('#demo-feedback').textContent=error;
  $('#run-button').disabled=!currentView.validation;
  $('#run-button').textContent=retryOriginal()?'重新核对原任务':currentView.validation?'诊断已选数据':'开始诊断';
  renderAssistantEntry();
}

async function pollRun(runId,confirmed=null) {
  const epoch=++currentView.pollEpoch;
  clearTimeout(currentView.pollTimer);
  try {
    const run = confirmed??await fetchJson(`/api/runs/${encodeURIComponent(runId)}`, {}, 10_000);
    if (epoch!==currentView.pollEpoch || currentView.activeRunId !== runId) return;
    const {expectedParent:parent,publication}=currentView;
    if(!matchesTask(runId,run,currentView.activeVersion,parent)||publication&&!samePublication(publication,run)) {
      isolateResponse();
      return;
    }
    currentView.activeVersion=run.inputVersion;
    showSubmissionScope();
    if(!publication&&!['queued','running'].includes(run.status)){
      currentView.publication=run;
      if(parent)notifyRevision();
    }
    renderRunState(run);
    if (run.status === 'queued' || run.status === 'running') {
      currentView.pollTimer = setTimeout(() => { void pollRun(runId); }, 1200);
    } else {
      $('#run-button').disabled = !currentView.validation;
      $('#run-button').textContent = !currentView.validation ? '开始诊断'
        : currentView.activeRunFromHistory ? '诊断已选数据' : '再次诊断';
      void refreshHistory();
      void refreshOperations();
    }
    return true;
  } catch (error) {
    if (epoch!==currentView.pollEpoch || currentView.activeRunId !== runId) return;
    stopFollowing();
    if (error?.status === 404) {
      resetResult();
      $('#run-status').textContent = '任务 ' + runId + ' 已失效。';
      $('#run-progress').replaceChildren();
      $('#run-error').hidden = false;
      $('#run-error').textContent = '任务已过期或不存在。请从近期任务中重新选择，或使用已预检的数据再次诊断。';
      $('#run-button').disabled = !currentView.validation;
      $('#run-button').textContent = currentView.validation ? '诊断已选数据' : '开始诊断';
      void refreshHistory();
      void refreshOperations();
      return;
    }
    $('#run-error').hidden = false;
    $('#run-error').textContent = `暂时无法刷新任务状态：${error?.name === 'AbortError' ? '请求超时' : error?.message || '连接失败'}。可点击“刷新任务状态”重试；任务可能仍在服务端执行。`+requestReference(error);
    if (currentView.demoRunId === runId) $('#demo-feedback').textContent = $('#run-error').textContent;
  } finally { if(epoch===currentView.pollEpoch)renderAssistantEntry(); }
}

async function submitRun(isDemo = false) {
  if (currentView.submitting || !currentView.validation || !currentView.datasetBody) return;
  if(currentView.validatedBody!==currentView.datasetBody){
    clearApproval();
    $('#validation-summary').textContent='数据已更改，请重新预检。';
    $('#validation-metrics').replaceChildren();
    return;
  }
  if(retryOriginal())return pollRun(currentView.activeRunId);
  const version=currentView.validation.inputVersion;
  const {mode,key}=claimRequest(version);
  const recovery=mode==='recover';
  if(!key){
    $('#run-error').hidden=false;
    $('#run-error').textContent=mode==='busy'?alreadyChecking:pendingLimit;
    if(mode==='full')$('#pending-receipts').open=true;
    return;
  }
  const body = currentView.datasetBody;
  const datasetName = currentView.datasetName;
  const scope=currentView.dataset.diagnosisCase;
  const share=canShareFile()?{'X-Run-Policy':$('#reuse-existing').checked?'reuse':'fresh'}:{};
  resetResult();
  currentView.submitting=true;
  $('#reuse-preference').hidden=true;
  const selection = currentView.runSelection;
  $('#run-button').disabled = true;
  $('#run-button').textContent = recovery?'正在核对…':'正在提交…';
  $('#run-error').hidden = true;
  $('#run-status').textContent = recovery?'正在核对原回执和任务版本…':'正在向本地服务提交诊断任务……';
  if(!isDemo)followUpload();
  try {
    const accepted = recovery?await lookupReminder(fetchJson,version,key,version):
      await postDataset('/api/runs', body, {'Idempotency-Key':key,'X-Input-Version':version,...share});
    if(recovery&&selection!==currentView.runSelection)return;
    if(recovery?['caseId','storeId','skuId'].some(field=>accepted[field]!==scope[field]):
      !matchesAdmission(accepted,scope,version,share['X-Run-Policy']))
      throw new Error('任务回执与预检内容不一致。');
    closeRequest(version,key);
    if (selection !== currentView.runSelection) {
      // Another input or history entry now owns the result panel.
      void refreshHistory();
      return;
    }
    leaveOtherCitation(accepted.runId);
    currentView.activeRunId = accepted.runId;
    currentView.activeVersion=version;
    currentView.joined=recovery||accepted.replayed?'retry':accepted.reuse??null;
    $('#reuse-existing').checked=false;
    if (isDemo) {
      currentView.demoRunId = accepted.runId;
      $('#demo-feedback').textContent = '示例已通过预检，正在执行诊断…';
    }
    currentView.activeRunFromHistory = false;
    currentView.importedFile = datasetName;
    $('#run-button').textContent = '诊断进行中';
    if(!recovery&&['queued','running'].includes(accepted.status))renderRunState(accepted);
    else $('#run-status').textContent='已找到同一次提交，正在获取原报告。';
    void refreshHistory();
    void pollRun(accepted.runId,recovery?accepted:null);
  } catch (error) {
    if(recovery){
      if(selection!==currentView.runSelection)return;
      stopFollowing();
      $('#run-error').hidden=false;
      $('#run-error').textContent=recoveryHint(error)+requestReference(error);
      $('#run-status').textContent='未能找回原任务。';
      $('#run-button').disabled=!currentView.validation;
      return;
    }
    const code=error?.status;
    if([400,403,409,410,412,413,415,422,428].includes(code))closeRequest(version,key);
    const refusal=capacityRefusal(error,version,key);
    if(selection!==currentView.runSelection)return;
    stopFollowing();
    if(code===412){
      clearApproval();
      $('#validation-summary').textContent='预检结果与提交的内容不一致，请重新预检。';
      $('#validation-summary').className='validation-summary error';
      $('#validation-metrics').replaceChildren();
      showStep(2);
    }
    const hint=refusal||({409:'本次提交与原内容冲突。请检查数据后重新诊断。',
      410:'原任务已过期。核对数据后可创建新任务。',
      412:'数据版本已改变，请重新预检。',
      400:'数据未通过校验，请检查输入。',503:'服务正在关闭，请稍后重试。'})[code] ||
      '尚未确认提交结果。请重试核对原任务，不会重新上传报表。';
    $('#run-error').hidden=false;
    $('#run-error').textContent=hint+requestReference(error);
    $('#run-status').textContent='未取得本次提交的报告。';
    $('#run-button').disabled=!currentView.validation;
    $('#run-button').textContent=[409,410,412,400].includes(code)?'开始诊断':'重试提交';
  } finally {
    releaseRequest(version,key);
    if(selection===currentView.runSelection){
      currentView.submitting=false;
      showSubmissionScope();
    }
  }
}

async function cancelActive(confirmed=false) {
  const id=currentView.activeRunId;
  const selection=currentView.runSelection;
  if(!id||!['queued','running'].includes(currentView.activeStatus))return;
  if(confirmed&&currentView.sharedDecision!==id)return;
  $('#run-cancel').disabled=true;
  $('#shared-stop').disabled=$('#shared-keep').disabled=true;
  clearTimeout(currentView.pollTimer);
  currentView.pollEpoch++;
  try {
    await postDataset('/api/runs/'+encodeURIComponent(id)+'/cancel','{}',confirmed?{'X-Confirm-Shared':id}:{});
    if(selection===currentView.runSelection)await pollRun(id);
  } catch(error) {
    if(selection!==currentView.runSelection)return;
    if(error?.status===409&&error.code==='SHARED_RUN'){
      currentView.sharedDecision=id;
      $('#shared-cancel').hidden=false;
      $('#run-cancel').hidden=true;
      $('#shared-keep').disabled=false;
      $('#shared-keep').focus({preventScroll:true});
      $('#shared-cancel').scrollIntoView({block:'nearest',behavior:'instant'});
      await pollRun(id);
    }else if([409,404].includes(error?.status))await pollRun(id);
    else{
      $('#run-error').hidden=false;
      $('#run-error').textContent='取消未确认。请刷新任务状态，必要时再次取消。'+requestReference(error);
    }
  } finally {
    if(selection===currentView.runSelection){
      $('#run-cancel').disabled=false;
      $('#shared-stop').disabled=$('#shared-keep').disabled=false;
    }
  }
}

function renderRunHistory(data) {
  currentView.history=data;
  renderAssistantEntry();
  const all=Array.isArray(data?.runs)?data.runs:[];
  $('#run-count').textContent=String(all.length);
  const query=$('#history-query').value.trim().toLowerCase();
  const filter=$('#history-filter').value;
  const runs=all.filter(row=>(!filter||(filter==='active'?['queued','running'].includes(row.status):filter===row.status))
    &&[row.runId,row.skuId,row.storeId].some(s=>String(s).toLowerCase().includes(query)));
  $('#run-history').innerHTML = runs.map((run) => {
    const declared = run.sourceDeclaration?.synthetic;
    const origin = publicSnapshot(run)?'UCI 公开汇总':declared === true ? '合成数据（自述）' : declared === false ? '非合成（自述，未核验）' : '数据类型未声明';
    return `<div class="run-history-item" data-outcome="${escapeHtml(run.outcome||'')}"><div><strong>${escapeHtml(runStatusLabel(run.status))} · ${escapeHtml(run.skuId || 'SKU 未知')}</strong>${renderReview.hasDraft(run)?'<span class="review-draft-badge">待继续的补查草稿</span>':''}${run.revisionNumber?'<span>补查复核 '+escapeHtml(run.revisionNumber)+'</span>':''}${run.outcome?'<span class="history-outcome">'+escapeHtml(outcomeLabels[run.outcome])+'</span>':''}<span>门店 ${escapeHtml(run.storeId)} · ${escapeHtml(run.createdAt ? new Date(run.createdAt).toLocaleString('zh-CN') : '时间未知')} · ${escapeHtml(origin)}</span><small>${escapeHtml(run.runId)}</small></div><button class="secondary-button" type="button" data-run-id="${escapeHtml(run.runId)}">${run.status === 'completed' ? '查看结果' : '查看状态'}</button></div>`;
  }).join('');
  $('#history-empty').hidden = runs.length > 0;
  if(all.length>0&&!runs.length) $('#history-empty').textContent='没有匹配的任务，请调整搜索条件。';
  else if (!data) $('#history-empty').textContent = '暂时无法读取历史任务。请确认本地服务已启动后刷新。';
  else $('#history-empty').textContent = `暂无任务。记录只保存在本机内存，最多 ${data.maxRecords || '有限'} 条，服务重启后清空。`;
}

async function refreshHistory() {
  const epoch=++currentView.historyEpoch;
  try {
    const data = await fetchJson('/api/runs');
    if(epoch!==currentView.historyEpoch)return;
    if (!Array.isArray(data?.runs)) throw new Error('任务列表格式不完整。');
    renderRunHistory(data);
  } catch (error) {
    if(epoch!==currentView.historyEpoch)return;
    if (!$('#run-history').children.length) renderRunHistory(null);
    else setImportStatus(`任务列表刷新失败：${error?.message || '服务不可用'}。已保留上次列表。`, 'error');
  }
}

function setCsvStatus(message, tone = '') {
  const status = $('#csv-status');
  status.className = `import-status ${tone}`;
  status.textContent = message;
}

function csvFileError(file){
  if(!file||!/[.]csv$/i.test(file.name))return '请选择扩展名为 .csv 的 CSV 报表。';
  if(file.size>1024*1024)return 'CSV 文件超过 1 MiB，请缩小后重试。';
  return '';
}

function enableCsvDrop(){
  const drop=$('#csv-drop'),input=$('#csv-file'),notice=$('#csv-drop-error');
  drop.addEventListener('dragover',event=>{
    event.preventDefault();
    event.dataTransfer.dropEffect='copy';
    drop.classList.add('is-over');
  });
  drop.addEventListener('dragleave',event=>{
    if(!drop.contains(event.relatedTarget))drop.classList.remove('is-over');
  });
  drop.addEventListener('drop',event=>{
    event.preventDefault();
    drop.classList.remove('is-over');
    const files=event.dataTransfer.files;
    const error=files.length!==1?'请一次只拖放一份 CSV 报表。':csvFileError(files[0]);
    if(error){
      notice.textContent=error+(input.files.length?' 已保留上次选择的文件。':'');
      notice.hidden=false;
      return;
    }
    input.files=files;
    input.dispatchEvent(new Event('change',{bubbles:true}));
  });
}

function beginInput(kind) {
  // Even a parse error is a new intent. No earlier file or demo may reclaim the form.
  const revision=++currentView.sourceRevision;
  launchError='';
  if(kind!=='demo'&&$('#demo-run').disabled)$('#demo-feedback').textContent='已切换到新的输入。';
  if(!currentView.datasetBody)return revision;
  currentView.datasetVersion++;
  currentView.preflightEpoch++;
  const wasCsv=currentView.datasetKind==='csv';
  currentView.dataset=currentView.datasetBody=currentView.datasetName=currentView.datasetKind=null;
  clearApproval();
  if(wasCsv&&!currentView.activeRunFromHistory)resetResult();
  else showStep(1);
  const message=kind==='csv'?'CSV 表单已修改，请重新点击“载入 CSV 并预检”。':'已切换数据，请先完成新数据的预检。';
  if(kind==='csv'||wasCsv)setCsvStatus(kind==='csv'?message:'已切换数据，需重新载入 CSV 才能诊断这份报表。');
  setImportStatus('上一份数据的预检已失效。');
  $('#dataset-summary').className='dataset-summary empty-state';
  $('#dataset-summary').textContent=kind==='csv'?'等待载入修改后的 CSV。':'尚未载入新数据。';
  $('#dataset-declaration').textContent='';
  $('#validation-summary').className='validation-summary empty-state';
  $('#validation-summary').textContent=message;
  $('#validation-metrics').replaceChildren();
  $('#validate-button').disabled=true;
  $('#run-button').textContent='开始诊断';
  return revision;
}
function onCsvEdit(){beginInput('csv')}

function explainCsvTime(){
  $('#csv-time-help').textContent=timeExplanation($('#csv-source-updated-at').value,$('#csv-exported-at').value)+
    '如不确定，请查阅原始导出记录。';
}

async function handleCsvSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) {
    setCsvStatus('请补齐门店、SKU、日期窗口、来源、两个实际时间及 CSV 文件。', 'error');
    return;
  }
  const file = $('#csv-file').files?.[0];
  if (!file) { setCsvStatus('请选择按日 CSV 文件。', 'error'); return; }
  const button = $('#csv-submit');
  if(button.disabled)return;
  const sourceRevision=beginInput('csv');
  const {runSelection}=currentView;
  button.disabled = true;
  button.textContent = '正在转换…';
  setCsvStatus('正在检查 CSV 格式与报表元数据……');
  try {
    if(csvFileError(file))throw new Error(csvFileError(file));
    const {csvText,scope} = await selectedCsv(file);
    if (sourceRevision !== currentView.sourceRevision || runSelection !== currentView.runSelection) return;
    const sourceName = $('#csv-source').value.trim();
    const storeId = $('#csv-store-id').value.trim();
    const skuId = $('#csv-sku-id').value.trim();
    if (!storeId || !skuId || !sourceName) throw new Error('请填写门店、SKU 和数据来源名称。');
    const sourceUpdatedAt = localInputToIso($('#csv-source-updated-at').value, '数据源最后更新时间');
    const fetchedAt = localInputToIso($('#csv-exported-at').value, '报表导出 / 获取时间');
    if (Date.parse(sourceUpdatedAt) > Date.parse(fetchedAt)) {
      throw new Error('数据源最后更新时间不能晚于报表导出 / 获取时间。');
    }
    const declaration = $('#csv-synthetic').value;
    const synthetic = declaration === '' ? undefined : declaration === 'true';
    const selectedDatesOnly=$('#csv-subset').checked;
    const windows={
      baselineWindow: { start: $('#csv-baseline-start').value, end: $('#csv-baseline-end').value },
      anomalyWindow: { start: $('#csv-anomaly-start').value, end: $('#csv-anomaly-end').value },
    };
    const caseId = await dailyCaseId(csvText,storeId,skuId,scope,selectedDatesOnly?windows:null);
    if (sourceRevision !== currentView.sourceRevision || runSelection !== currentView.runSelection) return;
    const dataset = buildDatasetFromDailyCsv({
      csvText, scope, storeId, skuId, allowMissingMetrics:$('#csv-partial').checked,
      selectedDatesOnly, ...windows,
      sourceName, sourceUpdatedAt, fetchedAt, synthetic, provenance: sourceName, caseId,
    });
    if(new TextEncoder().encode(JSON.stringify(dataset)).length>1024*1024){
      throw new Error('展开为逐日指标后超过 1 MiB。请缩短对比日期并勾选仅分析所选日期。');
    }
    setDataset(dataset, file.name, false, 'csv');
    setCsvStatus(`${file.name} 已转换为单店单 SKU 数据，正在进行服务端预检。来源和数据性质仅为你的声明，尚未经核验。`, 'success');
  } catch (error) {
    if (sourceRevision !== currentView.sourceRevision || runSelection !== currentView.runSelection) return;
    setCsvStatus(`CSV 导入失败：${error?.message || '请检查文件和表单。'}${currentView.datasetName ? ` 当前仍使用 ${currentView.datasetName}。` : ' 当前未载入数据。'}`, 'error');
  } finally {
    button.disabled = false;
    button.textContent = '载入 CSV 并预检';
  }
}

function downloadCsvTemplate() {
  const header = 'date,units_sold,paid_orders,visitors,stock_on_hand,price,promotion_active\n';
  const blob = new Blob([header], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = 'daily-ecommerce-template.csv';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setCsvStatus('已下载只有表头的空白模板；请从业务报表填写日期和指标，0 与空白缺失不要混淆。', 'success');
}

async function handleDatasetFileChange(event) {
  const input = event.target;
  const file = input.files?.[0];
  if (!file) return;
  const revision=beginInput('json');
  const selection = currentView.runSelection;
  input.disabled = true;
  try {
    if (file.size > 1024 * 1024) throw new Error('文件超过 1 MiB，请缩小后重试。');
    const dataset=parseUniqueJson(await fileText(file));
    const problem=fileIssue(dataset);
    if(problem)throw Error(describeIssue(problem));
    if (selection !== currentView.runSelection||revision!==currentView.sourceRevision) return;
    setDataset(dataset, file.name);
  } catch (error) {
    if (selection !== currentView.runSelection||revision!==currentView.sourceRevision) return;
    setImportStatus(`无法载入文件：${error?.message || '读取失败。'}${currentView.datasetName ? ` 当前仍使用 ${currentView.datasetName}。` : ' 当前未载入数据。'}`, 'error');
  } finally {
    input.value = '';
    input.disabled = false;
  }
}

function publicSelectionConflict(){
  const changes=[...document.querySelectorAll('#review-panel input')].some(el=>el.value);
  return !!(hasDraft()||changes||['json','csv'].includes(currentView.datasetKind)||currentView.submitting||
    ['queued','running'].includes(currentView.activeStatus)||$('#demo-run').disabled);
}
async function selectPublicItem(id){
  if(publicSelectionConflict())return '已保留当前导入或任务。可以先下载 JSON，完成当前操作后再载入。';
  const selector=$('#demo-sample');
  selector.value='uci';
  selector.dispatchEvent(new Event('change'));
  location.hash='workbench';
  await runDemo(id);
}
async function runDemo(publicSku=null) {
  const button = $('#demo-run');
  const selector = $('#demo-sample');
  const feedback = $('#demo-feedback');
  const draftRevision=beginInput('demo');
  const selection = currentView.runSelection;
  const id = selector.value;
  button.disabled = selector.disabled = true;
  feedback.textContent = '正在读取经营报表…';
  try {
    const isPublic = id === 'uci';
    const exampleUrl = isPublic ? (publicSku?'/api/datasets/uci/'+encodeURIComponent(publicSku):'/api/datasets/uci-example') : id === 'basket' ?
      '/api/datasets/basket-example' : ['steady','joint','gap','timing','weekday'].includes(id)
        ? '/api/datasets/examples/'+id : '/api/datasets/samples/' + encodeURIComponent(id);
    const dataset = await fetchJson(exampleUrl);
    if (currentView.runSelection !== selection||draftRevision!==currentView.sourceRevision) return;
    if(publicSku&&(dataset.diagnosisCase?.skuId!==publicSku||hasDraft()||
        [...document.querySelectorAll('#review-panel input')].some(el=>el.value)))throw Error('Changed selection');
    if (dataset.synthetic !== !isPublic) throw new Error('示例来源与选择不符，已停止。');
    const validation = isPublic ? setDataset(dataset, 'UCI 公开历史交易日汇总', false, 'public-sample')
      : setDataset(dataset, id === 'basket' ? '合成反例 · 流量增长却少卖了' : '合成示例 · ' + selector.selectedOptions[0].textContent, true);
    const demoSelection = currentView.runSelection;
    feedback.textContent = '正在预检示例数据…';
    await validation;
    if (currentView.runSelection !== demoSelection||draftRevision!==currentView.sourceRevision) return;
    if (!currentView.validation) {
      feedback.textContent = $('#validation-summary').textContent;
      return;
    }
    await submitRun(true);
    if (dataset === currentView.dataset && !currentView.activeRunId) {
      feedback.textContent = $('#run-error').textContent || '任务未提交，请重试。';
    }
  } catch (error) {
    if (draftRevision!==currentView.sourceRevision) return;
    feedback.textContent = '示例载入失败，请检查本地服务后重试。';
  } finally {
    button.disabled = selector.disabled = false;
  }
}

async function loadExampleDataset() {
  const button = $('#load-example');
  const revision=beginInput('example');
  const selection = currentView.runSelection;
  button.disabled = true;
  button.textContent = '正在载入…';
  try {
    const dataset = await fetchJson('/api/datasets/example');
    if (selection !== currentView.runSelection||revision!==currentView.sourceRevision) return;
    if (dataset?.synthetic !== true) throw new Error('示例接口未标明 synthetic=true，已拒绝载入。');
    setDataset(dataset, '内置合成示例', true);
  } catch (error) {
    if (selection !== currentView.runSelection||revision!==currentView.sourceRevision) return;
    setImportStatus(`合成示例载入失败：${error?.message || '服务不可用。'}`, 'error');
  } finally {
    button.disabled = false;
    button.textContent = '载入合成示例';
  }
}

async function downloadExampleDataset() {
  const button = $('#download-example');
  button.disabled = true;
  button.textContent = '正在准备…';
  try {
    const dataset = await fetchJson('/api/datasets/example');
    if (dataset?.synthetic !== true) throw new Error('示例接口未标明 synthetic=true，已拒绝下载。');
    const blob = new Blob([JSON.stringify(dataset, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = 'synthetic-ecommerce-dataset.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setImportStatus('已下载明确标记 synthetic=true 的示例 JSON。替换字段后可上传自有数据。', 'success');
  } catch (error) {
    setImportStatus(`下载示例失败：${error?.message || '服务不可用。'}`, 'error');
  } finally {
    button.disabled = false;
    button.textContent = '下载示例 JSON';
  }
}

$('.skip-link').addEventListener('click', event => {
  event.preventDefault();
  const main = $('#main');
  main.tabIndex = -1;
  main.focus({ preventScroll: true });
  main.scrollIntoView({ block: 'start' });
});
document.addEventListener('click',event=>{
  if(event.defaultPrevented||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey||event.button!==0)return;
  const citation=event.target.closest('a[href^="#evidence/"]');
  if(citation){
    forgetCitation();
    if(citation.closest('#assistant-messages')&&!$('#view-assistant').hidden){
      citationReturn={item:citation,hash:citation.hash,run:currentView.completedRunId,
        version:currentView.activeVersion,epoch:currentView.chatEpoch};
    }
  }
  if(citation&&citation.hash===location.hash){
    event.preventDefault();
    activateView();
  }
});
window.addEventListener('hashchange', activateView);
activateView();
$('#assistant-counter').addEventListener('click',()=>{if(currentView.assistantTopic)void sendAssistantMessage('那它有什么反证？',{shortcut:true});});
$('#assistant-end-topic').addEventListener('click',()=>{
  if(currentView.assistantBusy)return;
  setTopic(null);
  $('#assistant-feedback').textContent='已结束话题，仍可追问这份报告。';
  $('#assistant-input').focus();
});
$('#assistant-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void sendAssistantMessage($('#assistant-input').value);
});
$('#assistant-input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('#assistant-form').requestSubmit();
  }
});
renderAssistantSuggestions(defaultAssistantQuestions);
$('#assistant-resume').addEventListener('click',()=>{
  const row=$('#assistant-resume');
  if(!row.hidden&&row.dataset.resume)openHistoryRun(row.dataset.resume);
});
$('#assistant-demo').addEventListener('click',runAssistantExample);
for(const host of ['#assistant-readings','#assistant-suggestions'])$(host).addEventListener('click', (event) => {
  const button = event.target.closest('[data-question]');
  if (button && !button.disabled) void sendAssistantMessage(button.dataset.question,{shortcut:true});
});
$('#dataset-file').addEventListener('change', handleDatasetFileChange);
$('#csv-import-form').addEventListener('input', onCsvEdit);
$('#csv-import-form').addEventListener('change', onCsvEdit);
$('#csv-import-form').addEventListener('submit', handleCsvSubmit);
for(const id of ['#csv-source-updated-at','#csv-exported-at'])$(id).addEventListener('input',explainCsvTime);
explainCsvTime();
enableCsvDrop();
const selectedCsv=bindCsvPicker({fileError:csvFileError,metrics:businessMetricNames,onEdit:onCsvEdit,notify:setCsvStatus});
$('#csv-template').addEventListener('click', downloadCsvTemplate);
$('#load-example').addEventListener('click', loadExampleDataset);
$('#demo-run').addEventListener('click', () => { void runDemo() });
$('#repair-review').addEventListener('toggle',async()=>{
  if(!$('#repair-review').open)return;
  const host=$('#repair-lab');
  try{
    const module=await import('./repair-review.js');
    await module.mountRepair(host,fetchJson);
  }catch{host.textContent='调用实验暂不可用，请稍后再展开。'}
});
$('#focus-review').addEventListener('toggle',async()=>{
  if(!$('#focus-review').open)return;
  const host=$('#focus-lab');
  try{
    const module=await import('./focused-review.js');
    await module.mountFocus(host,fetchJson);
  }catch{host.textContent='问答实验暂不可用，请稍后再展开。'}
});
$('#completion-review').addEventListener('toggle',async()=>{
  if(!$('#completion-review').open)return;
  const host=$('#completion-lab');
  try{
    const module=await import('./completion-review.js');
    await module.mountCompletion(host,fetchJson);
  }catch{host.textContent='补查实验暂不可用，请稍后重试。'}
});
$('#public-replay').addEventListener('toggle',async()=>{
  if(!$('#public-replay').open)return;
  const host=$('#public-lab');
  try{
    const module=await import('./public-replay.js');
    await module.mountPublicReplay(host,fetchJson,selectPublicItem);
  }catch{host.textContent='公开复盘暂不可用，请稍后重试。'}
});
$('#demo-sample').addEventListener('change', () => {
  const publicReplay = $('#demo-sample').value === 'uci';
  $('#demo-label').textContent = publicReplay ? '公开交易汇总' : '合成数据';
  $('#demo-feedback').textContent = publicReplay
    ? 'UCI Online Retail · 仅有销量，不含访客、库存和原因标签。'
    : '不需要准备文件，可以先看一份示例。';
});
$('#download-example').addEventListener('click', downloadExampleDataset);
$('#validate-button').addEventListener('click', () => { void validateDataset(); });
$('#run-button').addEventListener('click', () => { void submitRun(); });
$('#run-cancel').addEventListener('click',()=>void cancelActive());
$('#shared-stop').addEventListener('click',()=>void cancelActive(true));
$('#shared-keep').addEventListener('click',()=>{
  if(currentView.sharedDecision!==currentView.activeRunId)return;
  currentView.sharedDecision=null;
  $('#shared-cancel').hidden=true;
  $('#run-cancel').hidden=false;
  $('#run-cancel').focus({preventScroll:true});
});
$('#history-query').addEventListener('input',()=>renderRunHistory(currentView.history));
$('#history-filter').addEventListener('change',()=>renderRunHistory(currentView.history));
$('#jump-json').addEventListener('click',()=>{$('#json-upload').open=true;});
$('#history-refresh').addEventListener('click', () => { void refreshHistory(); });
$('#run-refresh').addEventListener('click', () => {
  if (currentView.activeRunId) void pollRun(currentView.activeRunId);
});
$('#run-history').addEventListener('click', (event) => {
  const button = event.target.closest('[data-run-id]');
  if (!button) return;
  location.hash = '#workbench';
  openHistoryRun(button.dataset.runId);
});
loadData().catch((error) => {
  currentView.apiAvailable = false;
  setApiStatus();
  $('#experiment-provenance').textContent = `页面数据加载失败：${error?.message || '未知错误'}。请确认本地服务已启动。`;
  renderRunHistory(null);
}).finally(() => { $('#dataset-file').disabled = false; });
