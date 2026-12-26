import {DuplicateField,fileIssue,parseUniqueJson} from './runtime/input-format.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { KeyCapacityError } from './runtime/replay-index.ts';
import { createRequestMetrics, requestId, recordIssue } from './runtime/http-telemetry.ts';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { getFixture, makeCorpus } from './data/fixtures.ts';
import { diagnoseFixture, type DiagnosisReport } from './agent/diagnose.ts';
import { validateBusinessDataset, type BusinessDataset } from './data/json-tools.ts';
import { screenReview } from './runtime/screen-review.ts';
import {readTopic,replyForReport,type ReportTopic} from './runtime/continuation.ts';
import {completionView} from './runtime/completion-view.ts';
import {reviewWeekdays} from './runtime/weekday-review.ts';
import { businessOutcome } from './runtime/business-state.ts';
import { acceptBusinessInput,buildDatasetValidationSummary,IntakeError } from './runtime/intake.ts';
import { briefPolicy, renderBrief } from './runtime/brief.ts';
import type { Metric } from './domain/contracts.ts';
import { describeDataGaps } from './assistant/local-report.ts';
import { dailyProjection, operatorFigures } from './runtime/measurements.ts';
import { predatesObservedDay } from './algorithms/daily-observations.ts';

import { createRunStore, type RunStoreOptions } from './runtime/run-store.ts';
import { publicMatch } from './runtime/public-versions.ts';
import { HttpRequestError, versionOf } from './runtime/requests.ts';
export type { RunStoreOptions } from './runtime/run-store.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_ROOT = path.join(ROOT, 'web');
const MAX_JSON_BYTES = 1024 * 1024;
const RESPONSE_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

function isMissingFile(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';
}

function sendJson(response: ServerResponse, status: number, value: unknown,
  extraHeaders: Record<string, string> = {}): void {
  if(status>=400&&value&&typeof value==='object'&&Object.hasOwn(value,'code'))recordIssue(response,(value as {code:unknown}).code);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    ...RESPONSE_HEADERS,
    'x-request-id':requestId(response),
    ...extraHeaders,
    ...(status >= 400 ? { connection: 'close' } : {}),
  });
  response.end(JSON.stringify(value));
}

function requireLocalHost(request: IncomingMessage): string {
  const header = request.headers.host;
  if (typeof header !== 'string' || !/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i.test(header)) {
    throw new HttpRequestError(400, 'A single local Host header is required');
  }
  let host: URL;
  try { host = new URL(`http://${header}`); }
  catch { throw new HttpRequestError(400, 'Invalid Host header'); }
  if (!['127.0.0.1', 'localhost'].includes(host.hostname) || host.username || host.password ||
      host.pathname !== '/' || host.search || host.hash) {
    throw new HttpRequestError(403, 'Only local hosts are accepted');
  }
  return host.host;
}

function requireSameOriginForPost(request: IncomingMessage, expectedHost: string): void {
  const header = request.headers.origin;
  if (header === undefined) return; // CLI clients need not send Origin.
  if (typeof header !== 'string') throw new HttpRequestError(403, 'Cross-origin requests are not accepted');
  let origin: URL;
  try { origin = new URL(header); }
  catch { throw new HttpRequestError(403, 'Cross-origin requests are not accepted'); }
  if (origin.protocol !== 'http:' || origin.host !== expectedHost || origin.pathname !== '/' ||
      origin.search || origin.hash) {
    throw new HttpRequestError(403, 'Cross-origin requests are not accepted');
  }
}

export function buildDashboard(report: DiagnosisReport) {
  const {series,conflictedPairs}=dailyProjection(report.observations);
  const sourceMetrics = new Map<string, {
    source: string; metric: Metric; records: number; missing: number; error: number; stale: number; conflicts: number; latestUpdate: string | null;
  }>();
  for (const item of report.observations) {
    const key = JSON.stringify([item.source, item.metric]);
    const summary = sourceMetrics.get(key) ?? {
      source: item.source, metric: item.metric, records: 0, missing: 0, error: 0, stale: 0, conflicts: 0, latestUpdate: null,
    };
    summary.records += 1;
    if (item.status === 'missing') summary.missing += 1;
    if (item.status === 'error') summary.error += 1;
    if (predatesObservedDay(item)) summary.stale += 1;
    else if (conflictedPairs.has(`${item.observedDate}\0${item.metric}`)) summary.conflicts += 1;
    if (item.sourceUpdatedAt && (!summary.latestUpdate ||
        Date.parse(item.sourceUpdatedAt) > Date.parse(summary.latestUpdate))) {
      summary.latestUpdate = item.sourceUpdatedAt;
    }
    sourceMetrics.set(key, summary);
  }
  return {
    provenance: report.provenance,
    synthetic: report.synthetic,
    run: {
      outcome: businessOutcome(report),
      figures: operatorFigures(report, series),
      sensitivity:screenReview(report),
      completion:completionView(report),
      weekdays:reviewWeekdays(report.diagnosisCase,report.observations,report.verification.screening?.threshold),
      caseId: report.diagnosisCase.caseId,
      storeId: report.diagnosisCase.storeId,
      skuId: report.diagnosisCase.skuId,
      baselineWindow: report.diagnosisCase.baselineWindow,
      anomalyWindow: report.diagnosisCase.anomalyWindow,
      verification: report.verification,
      salesSummary: report.salesSummary,
      recommendation: report.recommendation,
      queryCount: report.queriedMetrics.length,
      queriedMetrics: report.queriedMetrics,
      repairRounds: report.repairRounds,
    },
    series,
    causes: report.ranking.map(item => {
      const support = report.evidence.find(evidence =>
        item.supportEvidenceIds.includes(evidence.evidenceId));
      const contradiction = report.evidence.find(evidence =>
        item.contradictionEvidenceIds.includes(evidence.evidenceId));
      return {
        ...item,
        explanation: support?.explanation ??
          (contradiction ? `反对证据：${contradiction.explanation}` :
            item.missingMetrics.length ? describeDataGaps(report, item) : '暂无可用证据'),
      };
    }),
    evidence: report.evidence,
    sources: [...sourceMetrics.values()],
    trace: report.trace,
    context: report.context,
    contextBudgetTokens: report.contextBudgetTokens,
    tokenAccounting: report.tokenAccounting,
  };
}

type RunStore = ReturnType<typeof createRunStore>;
const standaloneRunStore = createRunStore(buildDashboard);
const standaloneMetrics = createRequestMetrics();

export function readJsonBody(request: IncomingMessage, timeoutMs = 10_000): Promise<unknown> {
  const contentType = request.headers['content-type'];
  if (typeof contentType !== 'string' || contentType.split(';', 1)[0]!.trim().toLowerCase() !== 'application/json') {
    throw new HttpRequestError(415, 'Expected application/json request body');
  }
  const contentLength = request.headers['content-length'];
  if (contentLength !== undefined &&
      (typeof contentLength !== 'string' || !/^\d+$/.test(contentLength))) {
    throw new HttpRequestError(400, 'Invalid Content-Length');
  }
  if (contentLength !== undefined && Number(contentLength) > MAX_JSON_BYTES) {
    throw new HttpRequestError(413, 'Dataset exceeds 1 MiB limit');
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let finished = false;
    const timer = setTimeout(() => finish(new HttpRequestError(408, 'Request body timed out')), timeoutMs);
    function finish(error?: Error, value?: unknown): void {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      request.off('data', onData);
      request.off('end', onEnd);
      request.off('error', onError);
      request.off('close', onClose);
      if (error) {
        request.pause();
        reject(error);
      } else resolve(value);
    }
    function onData(chunk: Buffer | string): void {
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += part.length;
      if (bytes > MAX_JSON_BYTES) return finish(new HttpRequestError(413, 'Dataset exceeds 1 MiB limit'));
      chunks.push(part);
    }
    function onEnd(): void {
      if (contentLength !== undefined && bytes !== Number(contentLength)) {
        return finish(new HttpRequestError(400, 'Content-Length does not match request body'));
      }
      try {finish(undefined,parseUniqueJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))))}
      catch(error){
        finish(error instanceof DuplicateField?new HttpRequestError(400,'Duplicate JSON field',undefined,'DUPLICATE_FIELD'):
          new HttpRequestError(400,'Invalid JSON request body'));
      }
    }
    function onError(): void { finish(new HttpRequestError(400, 'Request body could not be read')); }
    function onClose(): void { finish(new HttpRequestError(400, 'Request body ended unexpectedly')); }
    request.on('data', onData);
    request.once('end', onEnd);
    request.once('error', onError);
    request.once('close', onClose);
    request.resume();
  });
}

async function readBusinessDataset(request: IncomingMessage): Promise<BusinessDataset> {
  const raw=await readJsonBody(request);
  const problem=fileIssue(raw,true);
  if(problem)throw new IntakeError(problem);
  return acceptBusinessInput(raw);
}

async function readAssistantMessage(request: IncomingMessage): Promise<{ runId?: string; message: string; topic?:ReportTopic }> {
  const raw = await readJsonBody(request);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpRequestError(400, 'Expected an object with message and optional runId');
  }
  const input = raw as Record<string, unknown>;
  if (typeof input.message !== 'string' || !input.message.trim() ||
      input.message.length > 4_000 || [...input.message].length > 2_000) {
    throw new HttpRequestError(400, 'Message must contain 1 to 2000 characters');
  }
  if (input.runId !== undefined &&
      (typeof input.runId !== 'string' || !/^run-[0-9a-f-]{36}$/.test(input.runId))) {
    throw new HttpRequestError(400, 'Invalid runId');
  }
  const runId=input.runId as string|undefined;
  return { message:input.message.trim(),runId,topic:readTopic(runId,input.topic) };
}

function assistantGuide(message: string) {
  const question = message.normalize('NFKC').toLowerCase();
  let answer: string;
  if (/可以问|问哪些|能问|问什么|范围|功能|帮助|help|topic/.test(question)) {
    answer = '你可以问日均销量和访客变了多少、哪天首次记录到零库存，以及销量下降的候选原因和反对证据。点击引用可以核对原始记录。';
  } else if (/准备|需要哪些|字段|列名|哪些数据/.test(question)) {
    answer = '先准备商品按日报表。跨店或多商品时请提供门店 ID 和商品 SKU，再选择一个商品。每行至少有日期和成交件数，最好再提供支付订单、访客、可售库存、商品价格和促销标记。未采集的数值留空，确实为零才填 0。';
  } else if (/上传|导入|csv|示例|数据/.test(question)) {
    answer = '在“数据与诊断”选择或拖入按日 CSV，填写门店、商品、对比日期和实际导出时间。点击“载入 CSV 并预检”，数据预检通过后开始诊断。也可以直接导入完整 JSON。';
  } else {
    answer = '当前是本地结构化报告问答，尚未连接大模型。请先选择示例或上传经营数据并创建诊断任务，等待任务完成后再提问。';
  }
  return {
    mode: 'local-report' as const,
    answer,
    referenceIds: [] as string[],
    suggestions: ['如何上传经营数据？', '诊断完成后可以问哪些问题？'],
  };
}

async function serveFile(requestPath: string, response: ServerResponse): Promise<void> {
  const routes: Record<string, { file: string; contentType: string }> = {
    '/': { file: 'index.html', contentType: 'text/html; charset=utf-8' },
    '/index.html': { file: 'index.html', contentType: 'text/html; charset=utf-8' },
    '/public-replay.js':{file:'public-replay.js',contentType:'text/javascript; charset=utf-8'},
    '/completion-review.js':{file:'completion-review.js',contentType:'text/javascript; charset=utf-8'},
    '/focused-review.js':{file:'focused-review.js',contentType:'text/javascript; charset=utf-8'},
    '/repair-review.js':{file:'repair-review.js',contentType:'text/javascript; charset=utf-8'},
    '/receipts.js':{file:'receipts.js',contentType:'text/javascript; charset=utf-8'},
    '/input-format.js':{file:'input-format.ts',contentType:'text/javascript; charset=utf-8'},
    '/intake.js':{file:'intake.js',contentType:'text/javascript; charset=utf-8'},
    '/evidence-reader.js':{file:'evidence-reader.js',contentType:'text/javascript; charset=utf-8'},
    '/review-sheet.js':{file:'review-sheet.js',contentType:'text/javascript; charset=utf-8'},
    '/supplements.js':{file:'supplements.js',contentType:'text/javascript; charset=utf-8'},
    '/supplements.css':{file:'supplements.css',contentType:'text/css; charset=utf-8'},
    '/operator-review.js':{file:'operator-review.js',contentType:'text/javascript; charset=utf-8'},
    '/operator-review.css':{file:'operator-review.css',contentType:'text/css; charset=utf-8'},
    '/business-view.js': {file:'business-view.js',contentType:'text/javascript; charset=utf-8'},
    '/runtime-ui.js': {file:'runtime-ui.js',contentType:'text/javascript; charset=utf-8'},
    '/operator.css': {file:'operator.css',contentType:'text/css; charset=utf-8'},
    '/app.js': { file: 'app.js', contentType: 'text/javascript; charset=utf-8' },
    '/csv-picker.js': { file: 'csv-picker.js', contentType: 'text/javascript; charset=utf-8' },
    '/daily-csv.js': { file: 'daily-csv.js', contentType: 'text/javascript; charset=utf-8' },
    '/styles.css': { file: 'styles.css', contentType: 'text/css; charset=utf-8' },
    '/data/multi-product.csv': {file:'data/multi-product.csv',contentType:'text/csv; charset=utf-8'},
    '/data/demo.json': { file: 'data/demo.json', contentType: 'application/json; charset=utf-8' },
  };
  const route = routes[requestPath];
  if (!route) return sendJson(response, 404, { error: 'Not found' });
  try {
    const dir=requestPath==='/input-format.js'?path.join(ROOT,'src','runtime'):WEB_ROOT;
    const body = await readFile(path.join(dir,route.file));
    response.writeHead(200, { 'content-type': route.contentType, ...RESPONSE_HEADERS });
    response.end(body);
  } catch (error) {
    if (isMissingFile(error)) sendJson(response, 404, { error: 'File not found' });
    else throw error;
  }
}

async function withClient<T>(response:ServerResponse,read:(signal:AbortSignal)=>Promise<T>){
  const controller=new AbortController();
  const closed=()=>{if(!response.writableEnded)controller.abort();};
  response.once?.('close',closed);
  if(response.destroyed)closed();
  try{return await read(controller.signal);}
  finally{response.off?.('close',closed);}
}

export async function handleAppRequest(request: IncomingMessage, response: ServerResponse,
  runStore: RunStore = standaloneRunStore, contextTokenCounter?: (text:string)=>number,
  metrics=standaloneMetrics): Promise<void> {
  metrics.begin(response,request.method,request.url);
  try {
    const localHost = requireLocalHost(request);
    const target = request.url ?? '/';
    if (!target.startsWith('/') || target.startsWith('//')) {
      throw new HttpRequestError(400, 'Invalid request target');
    }
    const url = new URL(target, 'http://localhost');
    if(request.headers['x-run-policy']!==undefined&&(request.method!=='POST'||url.pathname!=='/api/runs')){
      throw new HttpRequestError(400,'Sharing only applies to diagnostic jobs',undefined,'INVALID_POLICY');
    }

    if (url.pathname === '/api/assistant/status') {
      if (request.method !== 'GET') throw new HttpRequestError(405, 'Method not allowed', 'GET');
      return sendJson(response, 200, {
        mode: 'local-report',
        modelConfigured: false,
        description: '本地结构化报告问答；尚未接入大模型 API。',
        supportedTopics: ['销量下降的候选原因', '证据依据', '经营建议', '数据缺口', '比较两个候选原因', '指定原因的反证', '星期构成复核'],
      });
    }
    if (url.pathname === '/api/assistant/messages') {
      if (request.method !== 'POST') throw new HttpRequestError(405, 'Method not allowed', 'POST');
      requireSameOriginForPost(request, localHost);
      if (url.searchParams.size) throw new HttpRequestError(400, 'Assistant endpoint does not accept query parameters');
      const { runId, message, topic } = await runStore.receive(()=>readAssistantMessage(request));
      if (!runId) {
        return sendJson(response, 200, assistantGuide(message));
      }
      const run = runStore.get(runId);
      if (!run) return sendJson(response, 404, { error: 'Run not found' });
      if (run.status !== 'completed' || !run.report) {
        return sendJson(response, 409, { error: 'Diagnosis report is not available yet' });
      }
      const answer=replyForReport(run.report,message,topic);
      return sendJson(response, 200, {...answer,runId,inputVersion:run.inputVersion});
    }
    const demonstration=/^\/api\/datasets\/examples\/(steady|timing|joint|gap|weekday)$/.exec(url.pathname);
    if (url.pathname === '/api/datasets/basket-example' || demonstration) {
      if (request.method !== 'GET') throw new HttpRequestError(405, 'Method not allowed', 'GET');
      if (url.searchParams.size) throw new HttpRequestError(400, 'No query parameters allowed');
      const sampleName=demonstration?.[1]??'basket';
      const data = validateBusinessDataset(JSON.parse(await readFile(path.join(ROOT,'data','rehearsal',sampleName+'.json'),'utf8')));
      if (data.synthetic !== true) throw Error('Invalid synthetic replay');
      return sendJson(response,200,{diagnosisCase:data.diagnosisCase,observations:data.observations,
        provenance:data.provenance,synthetic:true});
    }
    const uci=/^\/api\/datasets\/uci\/(\d{5}[A-Z]{0,2})$/.exec(url.pathname);
    if(uci||url.pathname==='/api/evaluations/sensitivity'){
      if(request.method!=='GET')throw new HttpRequestError(405,'Method not allowed','GET');
      if(url.searchParams.size)throw new HttpRequestError(400,'No query parameters allowed');
      try{
        const {publicInput,publicReplay}=await import('./experiments/public-replay.ts');
        const data=uci?await publicInput(uci[1]!):await publicReplay();
        if(!data)return sendJson(response,404,{error:'Unknown public item'});
        if(uci&&(!('observations' in data)||!publicMatch(versionOf(data)).catalogMatch))throw Error('Public snapshot changed');
        return sendJson(response,200,data);
      }catch{
        return sendJson(response,409,{error:'Public records could not be verified',code:'PUBLIC_MISMATCH'});
      }
    }
    if (url.pathname === '/api/datasets/uci-example') {
      if (request.method !== 'GET') throw new HttpRequestError(405, 'Method not allowed', 'GET');
      if (url.searchParams.size) throw new HttpRequestError(400, 'No query parameters allowed');
      const data = validateBusinessDataset(JSON.parse(await readFile(path.join(ROOT,'data','uci-replay','example.json'),'utf8')));
      if (data.diagnosisCase.skuId!=='23203'||!publicMatch(versionOf(data)).catalogMatch)
        return sendJson(response,409,{error:'Public records could not be verified',code:'PUBLIC_MISMATCH'});
      return sendJson(response, 200, data);
    }
    const sample = /^\/api\/datasets\/samples\/(0[1-6])$/.exec(url.pathname);
    if (sample) {
      if (request.method !== 'GET') throw new HttpRequestError(405, 'Method not allowed', 'GET');
      if (url.searchParams.size) throw new HttpRequestError(400, 'Sample endpoint takes no query parameters');
      const filename = path.join(ROOT, 'data', 'mock-v1', 'files', 'examples', 'sample-' + sample[1] + '.json');
      const input = validateBusinessDataset(JSON.parse(await readFile(filename, 'utf8')));
      if (input.synthetic !== true) throw new Error('Bundled samples must be marked synthetic');
      return sendJson(response, 200, { diagnosisCase: input.diagnosisCase, observations: input.observations,
        provenance: input.provenance, synthetic: true });
    }
    if (url.pathname === '/api/datasets/example') {
      if (request.method !== 'GET') throw new HttpRequestError(405, 'Method not allowed', 'GET');
      if (url.searchParams.size) throw new HttpRequestError(400, 'Example endpoint does not accept query parameters');
      const raw = JSON.parse(await readFile(path.join(ROOT, 'examples', 'synthetic-stockout.json'), 'utf8'));
      const dataset = validateBusinessDataset(raw);
      if (dataset.synthetic !== true) throw new Error('Bundled example must be marked synthetic');
      return sendJson(response, 200, dataset);
    }
    if (url.pathname === '/api/datasets/validate') {
      if (request.method !== 'POST') throw new HttpRequestError(405, 'Method not allowed', 'POST');
      requireSameOriginForPost(request, localHost);
      if (url.searchParams.size) throw new HttpRequestError(400, 'Validation endpoint does not accept query parameters');
      const dataset = await runStore.receive(()=>readBusinessDataset(request));
      const inputVersion=versionOf(dataset);
      // No raw provenance or row data is returned by a preflight.
      return sendJson(response, 200, {...buildDatasetValidationSummary(dataset),inputVersion,
        sourceDeclaration:{authenticated:false,...publicMatch(inputVersion)}});
    }
    if (url.pathname === '/api/diagnose-dataset') {
      if (request.method !== 'POST') throw new HttpRequestError(405, 'Method not allowed', 'POST');
      requireSameOriginForPost(request, localHost);
      if (url.searchParams.size) throw new HttpRequestError(400, 'Import endpoint does not accept query parameters');
      const dataset = await runStore.receive(()=>readBusinessDataset(request));
      if(request.headers['idempotency-key']!==undefined)
        throw new HttpRequestError(400,'Use /api/runs for idempotent submissions',undefined,'KEY_REQUIRES_JOB');
      const data=await withClient(response,signal=>runStore.diagnoseNow(dataset,request.headers['x-input-version'],signal));
      return sendJson(response,200,data);
    }
    if (url.pathname === '/api/operations') {
      if (request.method !== 'GET') throw new HttpRequestError(405,'Method not allowed','GET');
      if (url.searchParams.size) throw new HttpRequestError(400,'No query parameters allowed');
      return sendJson(response,200,{...runStore.operations(),http:metrics.snapshot()});
    }
    if(url.pathname==='/api/runs/receipt'){
      if(request.method!=='POST')throw new HttpRequestError(405,'Method not allowed','POST');
      requireSameOriginForPost(request,localHost);
      if(url.searchParams.size)throw new HttpRequestError(400,'No query parameters allowed');
      const requestData=await runStore.receive(()=>readJsonBody(request));
      return sendJson(response,200,runStore.findReceipt(requestData,request.headers['idempotency-key']));
    }
    const correction=/^\/api\/runs\/(run-[0-9a-f-]{36})\/supplements(\/preview)?$/.exec(url.pathname);
    if(correction){
      if(request.method!=='POST') throw new HttpRequestError(405,'Method not allowed','POST');
      requireSameOriginForPost(request,localHost);
      if(url.searchParams.size)throw new HttpRequestError(400,'No query parameters allowed');
      const body=await runStore.receive(()=>readJsonBody(request));
      const expected=request.headers['x-input-version'];
      if(correction[2])return sendJson(response,200,runStore.preview(correction[1]!,body,expected));
      const accepted=runStore.supplement(correction[1]!,body,request.headers['idempotency-key'],expected,
        request.headers['x-revision-version']);
      return sendJson(response,202,accepted,{location:accepted.statusUrl});
    }
    const cancel = /^\/api\/runs\/(run-[0-9a-f-]{36})\/cancel$/.exec(url.pathname);
    if (cancel) {
      if (request.method !== 'POST') throw new HttpRequestError(405,'Method not allowed','POST');
      requireSameOriginForPost(request,localHost);
      const intent=await runStore.receive(()=>readJsonBody(request));
      if(url.searchParams.size||!intent||typeof intent!=='object'||Array.isArray(intent)||Object.keys(intent).length) {
        throw new HttpRequestError(400,'Cancellation expects an empty JSON object');
      }
      return sendJson(response,200,runStore.cancel(cancel[1]!,request.headers['x-confirm-shared']));
    }
    if (url.pathname === '/api/runs') {
      if (request.method === 'POST') {
        requireSameOriginForPost(request, localHost);
        if (url.searchParams.size) throw new HttpRequestError(400, 'Run creation does not accept query parameters');
        const dataset = await runStore.receive(()=>readBusinessDataset(request));
        const accepted = runStore.submit(dataset, request.headers['idempotency-key'],
          request.headers['x-input-version'],request.headers['x-run-policy']);
        return sendJson(response, 202, accepted, { location: accepted.statusUrl });
      }
      if (request.method !== 'GET') throw new HttpRequestError(405, 'Method not allowed', 'GET, POST');
      return sendJson(response, 200, runStore.list());
    }
    const download=/^\/api\/runs\/(run-[0-9a-f-]{36})\/(report|brief)$/.exec(url.pathname);
    if (download) {
      if (request.method !== 'GET') throw new HttpRequestError(405, 'Method not allowed', 'GET');
      if(url.searchParams.size) throw new HttpRequestError(400,'No query parameters allowed');
      const runId=download[1]!;
      const run = runStore.get(runId);
      if (!run) return sendJson(response, 404, { error: 'Run not found' });
      if (run.status !== 'completed' || !run.report) {
        return sendJson(response, 409, { error: 'Report is available only after a run completes' });
      }
      if(download[2]==='brief'){
        const body=renderBrief(run.report);
        response.writeHead(200,{...RESPONSE_HEADERS,'content-type':'text/html; charset=utf-8',
          'content-security-policy':briefPolicy,'x-request-id':requestId(response),
          'content-disposition':'attachment; filename="diagnosis-brief-'+runId+'.html"'});
        return response.end(body);
      }
      return sendJson(response, 200, run.report, {
        'content-disposition': `attachment; filename="diagnosis-report-${runId}.json"`,
      });
    }
    if (url.pathname.startsWith('/api/runs/')) {
      if (request.method !== 'GET') throw new HttpRequestError(405, 'Method not allowed', 'GET');
      const runId = url.pathname.slice('/api/runs/'.length);
      if (!/^run-[0-9a-f-]{36}$/.test(runId)) return sendJson(response, 404, { error: 'Run not found' });
      const run = runStore.get(runId);
      return run ? sendJson(response, 200, run) : sendJson(response, 404, { error: 'Run not found' });
    }
    if (request.method !== 'GET') throw new HttpRequestError(405, 'Method not allowed', 'GET');
    if (url.pathname === '/api/health') return sendJson(response, 200, { status: 'ok', mode: 'read-only-diagnosis' });
    if (url.pathname === '/api/cases') return sendJson(response, 200, {
      provenance: 'synthetic-fixture', synthetic: true,
      cases: makeCorpus().map(item => ({
        caseId: item.diagnosisCase.caseId,
        scenario: item.scenario,
        split: item.split,
      })),
    });
    const replayPath = /^\/api\/experiments\/replay\/([1-5])$/.exec(url.pathname);
    if (replayPath) {
      const { replay } = await import('./experiments/replay.ts');
      const result = await replay(Number(replayPath[1]), url.searchParams);
      if (!result) throw new HttpRequestError(400, 'Unsupported replay parameters');
      return sendJson(response, 200, result);
    }
    if(url.pathname==='/api/evaluations/completion'){
      if(url.searchParams.size)throw new HttpRequestError(400,'No query parameters allowed');
      try{
        const {sharedCompletionReview}=await import('./experiments/completion-review.ts');
        return sendJson(response,200,await sharedCompletionReview());
      }catch(error){
        return sendJson(response,isMissingFile(error)?404:409,{error:'Missing-day study could not be verified'});
      }
    }
    if(url.pathname==='/api/evaluations/focused-questions'){
      if(url.searchParams.size)throw new HttpRequestError(400,'No query parameters allowed');
      try{
        const {sharedFocusedReview}=await import('./experiments/focused-review.ts');
        return sendJson(response,200,await sharedFocusedReview());
      }catch(error){
        return sendJson(response,isMissingFile(error)?404:409,{error:'Question study could not be verified'});
      }
    }
    if(url.pathname==='/api/evaluations/read-repair'){
      if(url.searchParams.size)throw new HttpRequestError(400,'No query parameters allowed');
      try{
        const {sharedRepairReview}=await import('./experiments/repair-review.ts');
        return sendJson(response,200,await sharedRepairReview());
      }catch(error){
        return sendJson(response,isMissingFile(error)?404:409,{error:'Read study could not be verified'});
      }
    }
    if(url.pathname==='/api/evaluations/operator'){
      if(url.searchParams.size)throw new HttpRequestError(400,'No query parameters allowed');
      try{
        const {sharedOperatorReview}=await import('./experiments/operator-review.ts');
        return sendJson(response,200,await sharedOperatorReview());
      }catch(error){
        return sendJson(response,isMissingFile(error)?404:409,{error:'Review unavailable. Run npm run check:operator'});
      }
    }
    if (url.pathname === '/api/evaluations/extended') {
      const { extendedReview } = await import('./experiments/review.ts');
      try {
        return sendJson(response, 200, await extendedReview());
      } catch (error) {
        return sendJson(response, isMissingFile(error) ? 404 : 409, { error:'Run npm run eval:extended' });
      }
    }
    if (url.pathname === '/api/evaluations/mock-v1') {
      const { hash } = await import('node:crypto');
      const { sourceSnapshot } = await import('../eval/source-snapshot.ts');
      try {
        const [body, manifestBytes, source, script] = await Promise.all([
          readFile(path.join(ROOT, 'eval', 'results', 'mock-v1.json'), 'utf8'),
          readFile(path.join(ROOT, 'data', 'mock-v1', 'files', 'manifest.json')),
          sourceSnapshot(),
          readFile(path.join(ROOT, 'scripts', 'score-mock-bundle.ts')),
        ]);
        const manifest = JSON.parse(manifestBytes.toString());
        const result = JSON.parse(body);
        const { datasetVersion, split, synthetic, seed, manifestSha256, environment, commerce } = result;
        const { scheduler, budget, policy } = result.mechanisms;
        const groups = { scheduler, budget, policy, commerce };
        if (datasetVersion !== 'mock-v1' || manifest.version !== datasetVersion || seed !== manifest.seed ||
            synthetic !== true || manifest.synthetic !== true || split !== 'evaluation' ||
            hash('sha256', manifestBytes) !== manifestSha256 ||
            Object.entries(groups).some(([name, group]) =>
              manifest.counts.evaluation[name] !== result.counts[name] ||
              group.caseCount !== result.counts[name] || group.cases.length !== group.caseCount)) {
          return sendJson(response, 409, { error: 'Evaluation does not match the frozen manifest' });
        }
        // Only aggregate measures go to this read-only view, never individual labels or inputs.
        const aggregate = ({ cases, note, ...summary }: Record<string, unknown>) => summary;
        const { withoutTemporal, withoutQuality, withoutCounterEvidence } = result.rankingAblations;
        let missedSupported = 0;
        for (const row of commerce.cases) {
          if (row.label.decisionSupported && row.verification.full.abstained) missedSupported++;
        }
        return sendJson(response, 200, {
          datasetVersion, split, synthetic, seed, manifestSha256, counts: manifest.counts,
          sourceSha256: environment.sourceSha256,
          sourceCurrent: source.sourceSha256 === environment.sourceSha256 &&
            hash('sha256', script) === environment.scoringScriptSha256,
          scheduler: aggregate(scheduler), budget: aggregate(budget), policy: aggregate(policy),
          module4: commerce.module4, module5: commerce.module5, missedSupported,
          ablations: {
            withoutTemporal: aggregate(withoutTemporal), withoutQuality: aggregate(withoutQuality),
            withoutCounterEvidence: aggregate(withoutCounterEvidence),
          },
        });
      } catch (error) {
        if (!isMissingFile(error)) throw error;
        return sendJson(response, 404, { error: 'Run npm run mock:score first' });
      }
    }
    if (url.pathname === '/api/evaluations/latest') {
      let body: string;
      try { body = await readFile(path.join(ROOT, 'eval', 'results', 'latest.json'), 'utf8'); }
      catch (error) {
        if (!isMissingFile(error)) throw error;
        return sendJson(response, 200, {
          provenance: 'not-run', synthetic: true, generatedAt: null, modules: [], cases: [],
        });
      }
      return sendJson(response, 200, JSON.parse(body));
    }
    if (url.pathname === '/api/evaluations/cases.csv') {
      let body: Buffer;
      try { body = await readFile(path.join(ROOT, 'eval', 'results', 'case-results.csv')); }
      catch (error) {
        if (!isMissingFile(error)) throw error;
        return sendJson(response, 404, { error: 'Run npm run eval first' });
      }
      response.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="case-results.csv"',
        ...RESPONSE_HEADERS,
      });
      response.end(body);
      return;
    }
    if (url.pathname === '/api/dashboard' || url.pathname === '/api/diagnose') {
      const supplied = url.searchParams.getAll('caseId');
      if (supplied.length > 1 || supplied.some(id => !id.trim() || id.length > 128)) {
        throw new HttpRequestError(400, 'Supply one nonempty caseId of at most 128 characters');
      }
      const caseId = supplied[0] ?? makeCorpus()[0]!.diagnosisCase.caseId;
      const fixture = getFixture(caseId);
      if (!fixture) return sendJson(response, 404, { error: 'Unknown synthetic case' });
      const report=await withClient(response,signal=>runStore.immediate(
        (active,checkpoint)=>diagnoseFixture(fixture,{contextTokenCounter,signal:active,onTrace:checkpoint}),signal));
      return sendJson(response, 200, url.pathname === '/api/dashboard' ? buildDashboard(report) : report);
    }
    return serveFile(url.pathname, response);
  } catch (error) {
    if(response.destroyed||response.writableEnded)return;
    if (error instanceof HttpRequestError) return sendJson(response, error.status,
      { error:error.message, ...(error.code ? {code:error.code} : {}), ...(error instanceof IntakeError?{issue:error.issue}:{}) },
      error.allow ? {allow:error.allow} : error.status===429&&error.code!=='SHARE_CAPACITY' ? {'retry-after':error instanceof KeyCapacityError?String(error.retryAfter):'1'} : {});
    console.error('HTTP request failed:', error instanceof Error ? error.name : 'UnknownError');
    return sendJson(response, 500, { error: 'Internal server error' });
  }
}

export function createAppRequestHandler(options: RunStoreOptions = {}) {
  const runStore = createRunStore(buildDashboard, options);
  const metrics = createRequestMetrics();
  const handler = (request: IncomingMessage, response: ServerResponse) =>
    handleAppRequest(request, response, runStore, options.contextTokenCounter, metrics);
  return Object.assign(handler, { stop:runStore.stop,shutdown:runStore.shutdown });
}

export function createAppServer(options: RunStoreOptions = {}) {
  const handler = createAppRequestHandler(options);
  const pending=new Set<ServerResponse>();
  const server = createServer((request,response)=>{
    if(closing)return sendJson(response,503,{error:'Service is stopping',code:'SHUTDOWN'});
    pending.add(response);
    response.once('close',()=>pending.delete(response));
    void handler(request,response);
  });
  server.on('close', handler.stop);
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  let closing:ReturnType<typeof handler.shutdown>|undefined;
  function shutdown(graceMs=5000){
    if(closing)return closing;
    const drain=handler.shutdown(graceMs);
    if(!server.listening)return closing=drain;
    for(const response of pending)if(!response.headersSent)response.setHeader('Connection','close');
    const closed=new Promise<void>(resolve=>server.close(()=>resolve()));
    // Give a pending one-shot call a short window to return its final HTTP
    // status. A client holding a partial request cannot keep the socket forever.
    const cutoff=setTimeout(()=>server.closeAllConnections(),graceMs+500);
    return closing=Promise.all([drain,closed]).then(([state])=>state).finally(()=>clearTimeout(cutoff));
  }
  return Object.assign(server,{shutdown});
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT ?? '4173');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid PORT');
  const options: RunStoreOptions = {};
  if (process.argv.includes('--local-tokenizer')) {
    const { localTokenizer } = await import('./experiments/replay.ts');
    try { options.contextTokenCounter = await localTokenizer(); }
    catch { throw Error('无法加载本地分词器，请在项目根目录执行 npm ci。'); }
  }
  const server = createAppServer(options);
  const stop=()=>{
    process.off('SIGINT',stop);
    process.off('SIGTERM',stop);
    void server.shutdown().then(state=>{
      const detail=state.drained?'所有在途诊断均已结束。':
        '已停止等待。尚有 '+state.pendingTasks+' 个执行名额、'+state.pendingReads+' 次读取、'+state.pendingUploads+' 次上传未退出。';
      process.stdout.write('诊断服务已停止接单。'+detail+'\n');
    });
  };
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    if (address && typeof address === 'object') {
      process.stdout.write(`E-commerce diagnosis service: http://127.0.0.1:${address.port}/#workbench\n`);
    }
  });
}
