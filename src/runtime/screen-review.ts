import type { DiagnosisReport } from '../agent/diagnose.ts';
import { salesSensitivity } from '../algorithms/sales-screen.ts';

function percent(value:number,triggered:boolean,threshold:number){
  const magnitude=Math.abs(value)*100;
  const edge=threshold*100;
  const basic=magnitude.toFixed(1);
  if(value===0)return '0.0%';
  if(Number(basic)===0)return '不足 0.1%';
  if(value<0&&!triggered&&Number(basic)>=edge){
    for(let digits=2;digits<=4;digits++){
      const accurate=magnitude.toFixed(digits);
      if(Number(accurate)<edge)return accurate+'%';
    }
    return '不足 '+edge+'%';
  }
  return basic+'%';
}
export function screenReview(report:DiagnosisReport){
  const ratio=report.salesSummary.changeRatio;
  if(ratio===null||report.salesSummary.gap)return null;
  const result=salesSensitivity(report.diagnosisCase,report.observations,report.verification.screening?.threshold);
  if(!result)return null;
  const {level,checked,unavailable,flipCount,changeNeeded,examples,threshold,triggered}=result;
  const label=Number((threshold*100).toFixed(6))+'%';
  const displayPercent=percent(ratio,triggered,threshold);
  const headline=level==='sensitive'?'异常判断受个别日期影响':level==='limited'?'部分日期无法单独复核':
    '逐日复核后，门槛判断保持一致';
  const scope='每次排除一个有销量记录的日期，保留原日期范围。';
  const counts=checked?'可比较的 '+checked+' 次中，'+flipCount+' 次改变了是否达到 '+label+' 降幅的判断。':
    '每次排除一天后，原有记录都不足以继续比较。';
  const detail=scope+counts+(checked&&unavailable?'另有 '+unavailable+' 次不可比。':'');
  const margin=changeNeeded===null?'':'在有效日期不变的情况下，观察期总销量再'+
    (changeNeeded>0?'多 ':'少 ')+Math.abs(changeNeeded).toLocaleString('zh-CN')+' 件，'+
    (changeNeeded>0?'降幅才会低于':'降幅就会达到')+' '+label+'。';
  const action=examples.length?'建议先核对 '+examples.map(x=>x.date).join('、')+' 的成交和退单记录。':
    unavailable?'建议补齐缺失经营日，或延长两期后再对比。':'';
  const caveat='这项检查只评估降幅对单日数据的敏感程度，原始销量与归因证据均保留。';
  return {...result,headline,displayPercent,detail,margin,action,caveat};
}
export type ScreenReview=ReturnType<typeof screenReview>;
