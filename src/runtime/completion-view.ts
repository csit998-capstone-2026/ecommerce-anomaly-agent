import type {DiagnosisReport} from '../agent/diagnose.ts';
import {boundedRequest} from '../assistant/evidence-focus.ts';
import type {LocalReportAnswer} from '../assistant/local-report.ts';
import {planSalesChecks} from './sales-completion.ts';

const quantity=(n:bigint)=>n.toLocaleString('zh-CN')+' 件';
export function completionView(report:DiagnosisReport){
  const check=planSalesChecks(report,report.verification.screening?.threshold);
  if(!check)return null;
  const {boundary:r,missing:m,next}=check;
  const scope='缺报没有按零计算。这里仅核对 10% 降幅门槛，实际变化和原因仍需完整记录。';
  const title='销量缺报 '+(m.baseline+m.anomaly)+' 天';
  let detail:string;
  if(r.status==='both'){
    detail='两期都有缺报，对照期 '+m.baseline+' 天、观察期 '+m.anomaly+' 天。补齐一侧后才能算出另一侧的件数分界。';
  }else if(r.status==='certain'){
    detail='按已核对的成交件数，即使补齐其余日期，日均降幅'+(r.final?'仍会达到或超过 10%':'仍会低于 10%')+'。';
  }else{
    const n=BigInt(r.pivot);
    const recent=r.side==='anomaly';
    const direction=recent?['至少','低于']:['低于','至少'];
    detail=(recent?'观察期':'对照期')+'缺报日合计至多 '+quantity(n-1n)+'，日均降幅'+direction[0]+
      ' 10%。合计至少 '+quantity(n)+'，日均降幅'+direction[1]+' 10%。';
  }
  const action=next?'建议先核对 '+next+' 的成交件数。':'只判断是否达到门槛时，无需继续补查。';
  return {...check,title,detail,scope,action};
}
export type CompletionView=ReturnType<typeof completionView>;

export function completionQuestion(review:CompletionView|undefined,message:string):LocalReportAnswer|undefined{
  const q=message.normalize('NFKC');
  if(!review||boundedRequest(q)||/修改|写入|填入|代填|提交|库存|访客|价格|流量|转化|促销|调价|改价|降价|补货|星期构成/.test(q))return;
  if(!/缺报.*(几件|多少件|多少天|门槛|判断|销量|降幅|变化)|补齐.*(销量|缺报|降幅)|先(核对|查|补查|补)哪(一)?天.*(销量|成交)|缺了.*(天|日报|销量)/.test(q))return;
  return {mode:'local-report',answer:review.title+'。'+review.detail+review.action+review.scope,
    referenceIds:[],suggestions:['销量下降了多少？','异常判断有多稳定？','还需要补查哪些数据？']};
}
