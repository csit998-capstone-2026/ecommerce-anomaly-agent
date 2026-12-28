import {describeIssue,fileIssue,parseUniqueJson} from '../../src/runtime/input-format.ts';
import {acceptBusinessInput,buildDatasetValidationSummary} from '../../src/runtime/intake.ts';
import {publicMatch} from '../../src/runtime/public-versions.ts';
import {businessOutcome} from '../../src/runtime/business-state.ts';
import {dailyProjection,operatorFigures} from '../../src/runtime/measurements.ts';
import {completionView} from '../../src/runtime/completion-view.ts';
import {reviewWeekdays} from '../../src/runtime/weekday-review.ts';
import {screenReview} from '../../src/runtime/screen-review.ts';
import {publicationAudit} from '../../src/runtime/publication.ts';
import {createSnapshotReadTools} from '../../src/data/snapshot-tools.ts';
import {diagnoseWithTools} from '../../src/agent/diagnose.ts';
import {browserVersion,intakeMessage,localInputToIso} from '../../web/intake.js';
import {dailyCsvScopes,previewDailyCsv,dailyCaseId,buildDatasetFromDailyCsv} from '../../web/daily-csv.js';

export function checkSize(text,mib=1){
  if(typeof text!=='string'||!text.trim()||text.length>mib*1048576||new TextEncoder().encode(text).length>mib*1048576)
    throw Error('请提供非空且不超过 '+mib+' MiB 的 UTF-8 文件。');
}
export function parseDocument(text,mib){
  checkSize(text,mib);
  const input=parseUniqueJson(text);
  if(input?.data?.schema==='commerce.round.v1')throw Error('这是多商品巡检文件，请在巡检复核页取回单品报告。');
  return input;
}
export function verifiedInput(input){
  const issue=fileIssue(input);
  if(issue)throw Error(describeIssue(issue));
  try{return acceptBusinessInput(input)}catch(error){throw Error(intakeMessage(error))}
}
async function preview(input){
  verifiedInput(input);
  const inputVersion=await browserVersion(input);
  return {input,inputVersion,summary:buildDatasetValidationSummary(input)};
}
export async function inspectInput(raw){
  return preview(parseDocument(raw,1));
}
export function sheetScopes(raw){
  checkSize(raw);return dailyCsvScopes(raw);
}
export function sheetPreview(raw,scope){
  checkSize(raw);return previewDailyCsv(raw,scope);
}

export async function prepareSheet(raw,options){
  checkSize(raw);
  const {baselineWindow,anomalyWindow,updated,fetched,synthetic,scope}=options;
  const storeId=options.storeId?.trim(),skuId=options.skuId?.trim(),sourceName=options.sourceName?.trim();
  if(!sourceName||!storeId||!skuId)throw Error('请先填写门店、商品 SKU 和日报来源。');
  if(![true,false,undefined].includes(synthetic))throw Error('请确认数据性质。');
  if(!baselineWindow?.start||!baselineWindow.end||!anomalyWindow?.start||!anomalyWindow.end)
    throw Error('请指定完整的对照期和观察期。');
  const windows={baselineWindow,anomalyWindow};
  const sourceUpdatedAt=localInputToIso(updated,'来源的最后更新时间');
  const fetchedAt=localInputToIso(fetched,'报表导出时间');
  if(sourceUpdatedAt>fetchedAt)throw Error('更新时间不能晚于导出时间。');
  const caseId=await dailyCaseId(raw,storeId,skuId,scope,windows);
  const input=buildDatasetFromDailyCsv({
    csvText:raw,scope,storeId,skuId,sourceName,synthetic,sourceUpdatedAt,fetchedAt,caseId,...windows,
    provenance:sourceName,allowMissingMetrics:true,selectedDatesOnly:true
  });
  checkSize(JSON.stringify(input));
  return preview(input);
}

export function derived(report){
  const {series}=dailyProjection(report.observations);
  return {
    outcome:businessOutcome(report),figures:operatorFigures(report,series),sensitivity:screenReview(report),
    weekdays:reviewWeekdays(report.diagnosisCase,report.observations,report.verification.screening?.threshold),
    completion:completionView(report)
  };
}

export async function runDiagnosis(packet,expected,signal,observe){
  signal?.throwIfAborted();
  const {input,inputVersion}=structuredClone({input:packet.input,inputVersion:packet.inputVersion});
  if(!expected||expected!==inputVersion||await browserVersion(input)!==inputVersion)
    throw Error('数据版本已变，请重新预检并确认。');
  signal?.throwIfAborted();
  verifiedInput(input);
  const audit=publicationAudit();
  const agent=await diagnoseWithTools(structuredClone(input.diagnosisCase),createSnapshotReadTools(input,inputVersion),{
    synthetic:input.synthetic,provenance:input.provenance??'unverified-user-json',signal,
    onTrace(event){audit.observe(event);observe?.(structuredClone(event))}
  });
  signal?.throwIfAborted();
  if(!audit.accepts(input,agent))throw Error('复算与执行结果不一致，已停止发布。请重新预检原件。');
  const sourceDeclaration={synthetic:input.synthetic??null,provenance:input.provenance??null,
    authenticated:false,...publicMatch(inputVersion)};
  const report={...agent,inputVersion,sourceDeclaration,...derived(agent),runId:'run-'+crypto.randomUUID(),
    localEdition:'single-file-v1'};
  checkSize(JSON.stringify(report),16);
  return report;
}
