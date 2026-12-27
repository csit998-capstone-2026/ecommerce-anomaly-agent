import {parseCsv,dailyCsvScopes} from '../../web/daily-csv.js';
import {fileText,parseUniqueJson} from '../../src/runtime/input-format.ts';
import {inspectReport} from '../direction/artifact.js';
import {reviewDirection} from '../direction/signal.js';
import {reference} from './sales.js';

function sizeLimit(n,kind){
  const mb=kind==='report'?16:1;
  if(!Number.isSafeInteger(n)||n<=0||n>mb*1024*1024)
    throw Error('请选择非空、大小不超过 '+mb+' MiB 的'+(mb===1?'日报 CSV':'完整报告 JSON')+'。');
}
export async function readMeasured(file,kind){
  sizeLimit(file?.size,kind);
  return fileText(file);
}

export function readPrior(text,expected){
  sizeLimit(new TextEncoder().encode(text).length,'report');
  const r=parseUniqueJson(text);
  const decl=r?.sourceDeclaration;
  if(!decl||decl.authenticated!==false||![null,true,false].includes(decl.synthetic)||
    decl.synthetic!==r.synthetic||!((typeof decl.provenance==='string'&&decl.provenance.trim())||decl.provenance===null)||
    (decl.provenance??'unverified-user-json')!==r.provenance)
    throw Error('请选单个商品的完整诊断报告 JSON。巡检文件请先打开再下载本商品报告。');
  try{
    inspectReport(r,reviewDirection,expected);
    for(const row of r.observations){
      if(row.schemaVersion!==1||typeof row.source!=='string'||!row.source.trim())throw Error();
    }
  }catch{throw Error('原报告不完整、数据不一致或与当前任务不符，请重新下载。')}
  // The workbench serializes successful day counts as decimal integers.
  // Check the original token too, before a rounded fraction could pass as an integer.
  JSON.parse(text.replace(/^\uFEFF/,''),function(key,value,context){
    if(key==='value'&&this?.metric==='units_sold'&&value!=null&&
      (typeof context?.source!=='string'||!/^\d+$/.test(context.source)))
      throw Error('请用新版浏览器打开系统导出的报告，销量必须是整数。');
    return value;
  });
  return reference(r);
}

// dailyCsvScopes validates the bilingual header, field counts, and identifiers.
// Only inspect the chosen SKU, and never keep unrelated records in the result.
export function readLater(text,ref){
  sizeLimit(new TextEncoder().encode(text).length,'csv');
  const groups=dailyCsvScopes(text);
  if(!groups.some(g=>g.storeId===ref.storeId&&g.skuId===ref.skuId))
    throw Error('日报未找到原报告的门店 ID 和商品 SKU，请检查这两列及前导 0。');
  const [head,...rows]=parseCsv(text);
  // Match the CSV importer's exact aliases. An unknown column such as "sto re_id"
  // must not shadow the real store_id just because we ignore spaces in "门店 ID".
  const aliases=new Set(['门店id','店铺id','storeid','商品sku','sku','skuid','日期','成交件数']);
  const names=head.cells.map(v=>{
    const key=v.trim().toLowerCase(),alias=key.replaceAll(' ','');
    return aliases.has(alias)?alias:key;
  });
  const col=(...keys)=>names.findIndex(x=>keys.includes(x));
  const store=col('门店id','店铺id','store_id','storeid'),sku=col('商品sku','sku','sku_id','skuid');
  const date=col('日期','date'),units=col('成交件数','units_sold');
  const counts=new Map();
  let others=0,checked=0,end='';
  for(const {line,cells} of rows){
    if(cells[store]?.trim()!==ref.storeId||cells[sku]?.trim()!==ref.skuId){others++;continue}
    const day=cells[date].trim(),v=cells[units].trim();
    if(!/^\d{4}-\d\d-\d\d$/.test(day)||day.startsWith('0000')||!Number.isFinite(Date.parse(day))||
      !new Date(day).toISOString().startsWith(day))throw Error('日报第 '+line+' 行日期无效，请用 YYYY-MM-DD。');
    if(counts.has(day))throw Error('本商品 '+day+' 有多条销量，请先核实每个自然日的汇总。');
    if(v&&(!/^\d+(?:\.0+)?$/.test(v)||!Number.isSafeInteger(Number(v))))
      throw Error('日报第 '+line+' 行成交件数应为非负整数，未知请留空。');
    const value=v===''?null:Number(v);
    if(ref.counts.has(day)){
      if(ref.counts.get(day)!==value)
        throw Error('日报 '+day+' 与原报告的销量不一致。请核实口径或回到工作台重新诊断。');
      checked++;
    }
    counts.set(day,value);
    if(day>end)end=day;
  }
  if(end<ref.first)throw Error('请提供 '+ref.first+' 或之后的日报。');
  return {counts,others,checked,end};
}

export function coverageOf(data,start,end,settled){
  let outside=0,blank=0,unsettled=0;
  for(const [day,n] of data.counts){
    if(day<start||day>end)outside++;
    else if(day>settled)unsettled++;
    else if(n===null)blank++;
  }
  return {outside,inside:data.counts.size-outside,blank,unsettled,others:data.others,checked:data.checked};
}
