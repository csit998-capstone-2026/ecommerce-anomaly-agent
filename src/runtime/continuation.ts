import {parseFocus,boundedRequest} from '../assistant/evidence-focus.ts';
import {answerFromReport,type LocalReportAnswer} from '../assistant/local-report.ts';
import {completionQuestion,type CompletionView} from './completion-view.ts';
import {weekdayQuestion,type WeekdayReview} from './weekday-review.ts';
import {HttpRequestError} from './requests.ts';

const names={stockout:'缺货',traffic_decline:'访客流量',conversion_decline:'支付转化',price:'价格',promotion_active:'促销'};
export type ReportTopic={subject:keyof typeof names;runId:string;inputVersion:string};
type Reply=LocalReportAnswer & {topic?:ReportTopic;continued?:true};
type Scope=Parameters<typeof answerFromReport>[0] & {
  weekdays?:WeekdayReview;completion?:CompletionView;runId:string;inputVersion:string;
};
function mismatch():never {
  throw new HttpRequestError(409,'Report topic belongs to a different run or input version',undefined,'TOPIC_MISMATCH');
}

// This is an untrusted selection of one dimension of a report. It cannot select the report itself.
export function readTopic(runId:string|undefined,raw:unknown):ReportTopic|undefined{
  if(raw===undefined)return;
  if(!runId||!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==3||
    !Object.hasOwn(raw,'subject')||!Object.hasOwn(raw,'runId')||!Object.hasOwn(raw,'inputVersion')){
    throw new HttpRequestError(400,'Invalid report topic',undefined,'BAD_TOPIC');
  }
  const topic=raw as ReportTopic;
  if(typeof topic.subject!=='string'||!Object.hasOwn(names,topic.subject)||
    typeof topic.runId!=='string'||!/^run-[a-f0-9-]{36}$/.test(topic.runId)||
    typeof topic.inputVersion!=='string'||!/^[a-f0-9]{64}$/.test(topic.inputVersion)){
    throw new HttpRequestError(400,'Invalid report topic',undefined,'BAD_TOPIC');
  }
  if(runId!==topic.runId)mismatch();
  return {subject:topic.subject,runId,inputVersion:topic.inputVersion};
}

// Rewrite only whole, short follow-ups. A keyword anywhere in a longer sentence is insufficient.
function followUp(message:string){
  if(message.length>80)return;
  const q=message.normalize('NFKC').replace(/[\s,。.!?、]/g,'').replace(/^那(?:么)?/,'');
  const limit=/只(?:看|列|要|给)(?:出)?[两2二]条$/;
  const suffix=limit.test(q)?'只看两条。':'';
  const body=q.replace(limit,'');
  if(/^(反证|反例|反对证据|依据|支持证据)呢$/.test(body))return body+suffix;
  const noun='(?:它|这点|这一点|(?:该|这个|这一|上述)(?:原因|因素|假设|判断))';
  const question=body.replace(new RegExp('^支持'+noun+'的'),'支持的').replace(new RegExp('^'+noun),'');
  if(question===body)return;
  if(/^(?:的|有|有哪些|有什么)?(?:反证|反例|反对证据|不支持的证据|证据|依据|支持证据|支持的证据)(?:是什么|有什么|是哪些|有哪些|吗|呢)?$/.test(question)){
    return (/反证|反例|反对|不支持/.test(question)?'的反证有哪些？':'的证据有哪些？')+suffix;
  }
  if(/^(?:是(?:不是)?(?:主要原因|主因)|能(?:否)?解释(?:销量)?下(?:降|跌))(?:吗|呢)?$/.test(question)){
    return '能解释销量下降吗？'+suffix;
  }
}

export function replyForReport(report:Scope,message:string,topic?:ReportTopic):Reply{
  if(topic&&(topic.runId!==report.runId||topic.inputVersion!==report.inputVersion))mismatch();
  const handled=boundedRequest(message)??completionQuestion(report.completion,message)??weekdayQuestion(report.weekdays,message);
  if(handled)return handled;
  if(report.verification.screening)return answerFromReport(report,message);
  const focus=parseFocus(message);
  if(focus){
    const answer=answerFromReport(report,message);
    if(focus.causes.length!==1)return answer;
    const cause=focus.causes[0];
    const subject=cause==='price_or_promotion_change'?focus.offer:cause;
    return subject?{...answer,topic:{subject,runId:report.runId,inputVersion:report.inputVersion}}:answer;
  }
  const next=followUp(message);
  if(!next)return answerFromReport(report,message);
  if(!topic)return {mode:'local-report',answer:'请先说明要追问哪个原因，例如缺货、流量、转化、价格或促销。',referenceIds:[],
    suggestions:['缺货的反证有哪些？','访客流量下降的证据有哪些？','支付转化的依据是什么？']};
  return {...answerFromReport(report,names[topic.subject]+next),topic,continued:true};
}
