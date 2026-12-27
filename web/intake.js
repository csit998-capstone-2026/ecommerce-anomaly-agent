import { preflightNote } from './business-view.js';

// Match the version protocol in src/runtime/requests.ts. Only object keys are sorted.
function normalized(value,depth=0){
  if(depth>32||typeof value==='number'&&!Number.isFinite(value))throw new Error('Invalid dataset structure');
  if(value===null||typeof value!=='object')return JSON.stringify(value);
  if(Array.isArray(value))return '['+value.map(v=>normalized(v,depth+1)).join(',')+']';
  return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+normalized(value[k],depth+1)).join(',')+'}';
}
export async function browserVersion(data){
  return snapshotDigest(normalized(data));
}
export async function snapshotDigest(text){
  const bytes=new TextEncoder().encode(text);
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('');
}
export async function preflightMatches(data,validation){
  const expected=data.diagnosisCase,actual=validation?.scope;
  if(!actual||!expected||validation.valid!==true||validation.observationCount!==data.observations.length)return false;
  if(actual.storeId!==expected.storeId||actual.skuId!==expected.skuId)return false;
  for(const period of ['baselineWindow','anomalyWindow']){
    if(!actual[period]||!expected[period]||actual[period].start!==expected[period].start||
       actual[period].end!==expected[period].end)return false;
  }
  return await browserVersion(data)===validation.inputVersion;
}

export function localInputToIso(value,label){
  if(!value)throw new Error('请填写'+label+'，不能用当前时间代替。');
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(value))throw new Error(label+'不是有效的本地日期和时间。');
  const date=new Date(value);
  if(!Number.isFinite(date.getTime()))throw new Error(label+'不是有效时间。');
  const local=new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,value.length);
  if(local!==value)throw new Error(label+'在当地不存在，请核对日历和夏令时。');
  return date.toISOString();
}

export function timeExplanation(updated,fetched){
  const tz=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const prefix='按设备时区 '+tz+' 填入实际时间。';
  const stamp=iso=>iso.slice(0,19).replace('T',' ')+' UTC';
  try{
    const a=updated?localInputToIso(updated,'原表更新时间'):null;
    const b=fetched?localInputToIso(fetched,'获取时间'):null;
    return prefix+(a?'原表更新于 '+stamp(a)+'。':'')+(b?'获取于 '+stamp(b)+'。':'')+
      (a&&b&&a>b?'请核对时间顺序。':'以经营日的 UTC 零点核对数据时效。');
  }catch(error){return prefix+error.message;}
}

const how={
  structure:'请提供完整的诊断信息和记录数组。', version:'请使用 schemaVersion 1。',
  required:'标识与来源必填，请检查空字符串。',declaration:'来源说明应为文本，合成标记应为布尔值。',
  period:'请检查两期的起止日期。对照期应早于观察期，且不能重叠。',
  scope:'记录的商品、门店或任务与当前范围不符。请只导入一个商品。',day:'请检查经营日期格式及其所在时段。',
  unit:'单位与指标不符，请按模板核对。',metric:'指标名无法识别，请核对模板。',time:'请核对原表更新时间和获取时间，注明时区并确认先后顺序。',
  number:'有效记录必须提供大于或等于 0 的数值。',count:'件数、订单数、访客数和库存应为非负整数。',
  flag:'促销状态用 0 或 1 表示。',empty_value:'缺失或错误记录的数值必须为 null。',error:'错误记录需要填写错误说明。',
  status:'状态只能为 ok、missing 或 error。',range:'数值或累计计数过大，请核实单位并缩短日期范围。',
  duplicate_id:'记录编号重复，请核对后去重。',duplicate_day:'同一来源在同一天对同一指标重复报数，请先去重。',
};
const titles={caseId:'任务标识',observationId:'记录编号',storeId:'门店',skuId:'商品编号',observedDate:'经营日期',
  source:'数据来源',sourceUpdatedAt:'时间',value:'数值',metric:'指标',unit:'单位',status:'状态',error:'错误说明',
  diagnosisCase:'诊断范围',observations:'观测记录',schemaVersion:'版本',provenance:'来源声明',synthetic:'数据声明',dataset:'文件'};
const reasons={missing:'缺失',absent:'无记录',error:'读取失败',stale:'过期',conflict:'来源冲突'};
export function intakeMessage(error){
  const issue=error?.issue;
  if(error?.name==='AbortError')return '服务超时，请稍后重试。';
  if(issue&&Object.hasOwn(how,issue.code)&&Object.hasOwn(titles,issue.field)){
    const line=Number.isInteger(issue.row)?'第 '+issue.row+' 条记录':'';
    const related=Number.isInteger(issue.related)?'（与第 '+issue.related+' 条重复）':'';
    return line+titles[issue.field]+related+'。'+how[issue.code];
  }
  if(error?.status===413)return '数据超过 1 MiB，请缩短区间后再上传。';
  if(error?.status===429)return '本机当前接收的文件过多，可稍后点重新预检。';
  return error?.status===400?'文件内容不完整，请检查商品、日期和数值格式。':'本地服务暂不可用，请确认服务已启动后重试。';
}
function make(parent,tag,content,classes=''){
  const item=document.createElement(tag);
  if(content!==null)item.textContent=content;
  if(classes)item.className=classes;
  parent.append(item);
  return item;
}
function remedies(host,data,names){
  const list=data.repairs;
  if(!list?.segments?.length)return;
  const date=/^\d{4}-\d\d-\d\d$/;
  const valid=list.segments.filter(r=>Object.hasOwn(names,r.metric)&&Object.hasOwn(reasons,r.reason)&&
    date.test(r.start)&&date.test(r.end)&&Number.isSafeInteger(r.days)&&r.days>=1);
  if(!valid.length)return;
  const panel=make(host,'details',null);
  panel.id='repair-rows';
  make(panel,'summary','查看需核对的日期（'+list.totalSegments+' 段）');
  make(panel,'p','相邻同类问题已合并。无记录表示原文件没有这一项，缺失表示原表明确标记未取得数值。'+
    (list.truncated?'下方和下载清单仅包含优先的 '+valid.length+' 段。':''));
  const rows=make(panel,'ul',null);
  const csv=['指标,时段,起始日期,结束日期,天数,问题'];
  for(const row of valid){
    const title=names[row.metric],reason=reasons[row.reason],period=row.window==='baseline'?'对照期':'观察期';
    const span=row.start===row.end?row.start:row.start+' 至 '+row.end;
    const li=make(rows,'li',null);
    make(li,'strong',title+' · '+reason);
    make(li,'span',period+'　'+span+'（'+row.days+' 天）');
    csv.push([title,period,row.start,row.end,row.days,reason].join(','));
  }
  const button=make(panel,'button',list.truncated?'下载已列出的日期':'下载核对清单','secondary-button');
  button.type='button';
  button.id='repair-export';
  button.addEventListener('click',()=>{
    const url=URL.createObjectURL(new Blob(['\uFEFF'+csv.join('\r\n')+'\r\n'],{type:'text/csv;charset=utf-8'}));
    const link=make(panel,'a',null);
    link.href=url;
    link.download='inspection-dates.csv';
    link.click();
    link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
}
function coverage(window){
  const available=window.usableDays??window.validDays;
  const percent=(window.usableRatio??window.coverageRatio??0)*100;
  return available+' / '+window.totalDays+' 天（'+percent.toFixed(1)+'%）';
}

export function showIntake(summary,tableHost,data,names,windowLabel){
  const scope=data.scope||{};
  const metrics=Array.isArray(data.metrics)?data.metrics:[];
  const conflicts=Number(data.conflicts?.count)||0;
  const stale=metrics.reduce((total,item)=>total+(Number(item.stale)||0),0);
  const warning=preflightNote(data,names);
  const note=(conflicts?'发现 '+conflicts+' 处来源冲突，已从可用天数中剔除。':'未发现多来源数值冲突。')+
    (stale?'已剔除 '+stale+' 条过期记录。':'');
  summary.className='validation-summary '+(warning||conflicts||stale?'warning':'success');
  summary.replaceChildren();
  tableHost.replaceChildren();
  make(summary,'strong','结构预检通过 · '+data.observationCount.toLocaleString('zh-CN')+' 条记录');
  make(summary,'span','门店 '+scope.storeId+' · SKU '+scope.skuId+' · 对照期 '+windowLabel(scope.baselineWindow)+
    ' · 观察期 '+windowLabel(scope.anomalyWindow));
  make(summary,'span',note);
  if(warning)make(summary,'span',warning,'readiness-warning');
  if(!metrics.length){make(tableHost,'div','预检服务未返回指标统计。','empty-state');return}
  const wrapper=make(tableHost,'div',null,'table-scroll');
  const table=make(wrapper,'table',null,'validation-table');
  make(table,'caption','逐日可用性，同日有效来源一致计一天','sr-only');
  const header=make(make(table,'thead',null),'tr',null);
  for(const title of ['指标','对照期可用天数','观察期可用天数','无记录天数','失效天数','冲突天数'])make(header,'th',title).scope='col';
  const body=make(table,'tbody',null);
  for(const metric of metrics){
    const row=make(body,'tr',null);
    make(row,'th',names[metric.metric]).scope='row';
    for(const period of [metric.baseline,metric.anomaly])make(row,'td',coverage(period));
    for(const key of ['absentDays','invalidDays','conflictDays']){
      make(row,'td',String((metric.baseline[key]??0)+(metric.anomaly[key]??0)));
    }
  }
  const noteText='后三列为两期合计。失效表示当天只有缺失、过期或读取失败的记录。';
  make(tableHost,'p',noteText,'intake-note');
  remedies(tableHost,data,names);
}
