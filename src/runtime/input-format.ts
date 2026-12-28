// Single dependency-free module shared by CLI, HTTP and the browser.
// Keep ECMAScript syntax: the server exposes only this file as input-format.js.
export class DuplicateField extends Error{
  constructor(){super('JSON 的同一对象中有重复字段。请核对原始文件。')}
}
export function parseUniqueJson(source=''){
  const text=source.charCodeAt(0)===0xfeff?source.slice(1):source;
  let decoded;
  try{decoded=JSON.parse(text)}catch{throw Error('JSON 格式无效，请检查文件内容。')}
  // Native parsing first validates the grammar. A second pass retains keys
  // before duplicate names would be lost. Decode escaped keys exactly once.
  const stack=[];
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(ch==='{'||ch==='['){
      if(stack.length>=33)throw Error('JSON 嵌套层数过多，请检查数据格式。');
      stack.push(ch==='{'?new Set():null);
    }else if(ch==='}'||ch===']')stack.pop();
    else if(ch==='"'){
      const first=i++;
      let escaped=false;
      while(text[i]!=='"'){
        if(text[i]==='\\'){escaped=true;i++}
        i++;
      }
      const seen=stack.at(-1);
      if(!seen)continue;
      let after=i+1;
      while(after<text.length&&text.charCodeAt(after)<=32)after++;
      if(text[after]!==':')continue;
      const key=escaped?JSON.parse(text.slice(first,i+1)):text.slice(first+1,i);
      if(seen.has(key))throw new DuplicateField();
      seen.add(key);
    }
  }
  return decoded;
}

const top=new Set(['diagnosisCase','observations','synthetic','provenance']);
const scopeFields=new Set(['schemaVersion','caseId','storeId','skuId','baselineWindow','anomalyWindow']);
const timeFields=new Set(['start','end']);
const rowFields=new Set(['schemaVersion','observationId','caseId','storeId','skuId','observedDate',
  'metric','unit','value','source','sourceUpdatedAt','fetchedAt','status','error']);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const extra=(value,keys)=>object(value)&&Object.keys(value).some(k=>!keys.has(k));
const result=value=>object(value)&&Array.isArray(value.observations)&&object(value.diagnosisCase)&&
  object(value.verification)&&(Array.isArray(value.ranking)||Array.isArray(value.queriedMetrics)||object(value.salesSummary));

export function fileIssue(data,api=false){
  if(!object(data))return null;
  if(result(data)||result(data.report))return {field:'dataset',code:'report'};
  // Older programmatic clients may include top-level experiment metadata.
  // The service never treats it as instructions or copies it into the report.
  if(!api&&extra(data,top))return {field:'dataset',code:'extension'};
  const scope=data.diagnosisCase;
  if(extra(scope,scopeFields))return {field:'diagnosisCase',code:'extension'};
  for(const field of ['baselineWindow','anomalyWindow']){
    if(extra(scope?.[field],timeFields))return {field,code:'extension'};
  }
  if(Array.isArray(data.observations)){
    const i=data.observations.findIndex(row=>extra(row,rowFields));
    if(i>=0)return {field:'observations',row:i+1,code:'extension'};
  }
  return null;
}

export function describeIssue(issue){
  if(issue.code==='report')return '这是诊断报告，可能只含部分指标。请改用原始日报或已保存的输入 JSON。';
  const where=issue.row?'第 '+issue.row+' 条记录':'文件';
  return where+'含有未声明字段。请对照输入模板移除额外字段，勿提交客户信息。';
}
export async function fileText(file){
  // Blob.text() silently replaces unreadable bytes. Re-decode suspicious
  // input strictly to distinguish that case from a genuine U+FFFD character.
  const text=await file.text();
  if(!text.includes('\ufffd'))return text;
  try{return new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())}
  catch{throw Error('文件包含无效的 UTF-8 字节。请用 UTF-8 编码重新导出。')}
}
