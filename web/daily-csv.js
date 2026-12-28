export const METRIC_UNITS = Object.freeze({
  units_sold: 'items',
  paid_orders: 'orders',
  visitors: 'visitors',
  stock_on_hand: 'items',
  price: 'CNY',
  promotion_active: 'flag',
});

const METRICS = Object.keys(METRIC_UNITS);
const REQUIRED_HEADERS = ['date', ...METRICS];
const COUNT_METRICS = new Set(['units_sold', 'paid_orders', 'visitors', 'stock_on_hand']);

export function parseCsv(csvText) {
  if (typeof csvText !== 'string') throw new Error('CSV 内容必须是文本。');
  const text = csvText.startsWith('\uFEFF') ? csvText.slice(1) : csvText;
  const records = [];
  let cells = [];
  let field = '';
  let inQuotes = false;
  let closedQuote = false;
  let line = 1;
  let rowLine = 1;

  function finishField() {
    cells.push(field);
    field = '';
    closedQuote = false;
  }

  function finishRow() {
    finishField();
    if (!(cells.length === 1 && cells[0].trim() === '')) {
      records.push({ cells, line: rowLine });
    }
    cells = [];
  }

  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    const newline = char === '\n' || char === '\r';
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index++;
        } else {
          inQuotes = false;
          closedQuote = true;
        }
      } else if (newline) {
        field += '\n';
        if (char === '\r' && text[index + 1] === '\n') index++;
        line++;
      } else {
        field += char;
      }
      continue;
    }
    if (closedQuote && char !== ',' && !newline && char !== ' ' && char !== '\t') {
      throw new Error(`CSV 第 ${line} 行：引号结束后只能接逗号或换行。`);
    }
    if (char === ',') {
      finishField();
    } else if (newline) {
      finishRow();
      if (char === '\r' && text[index + 1] === '\n') index++;
      line++;
      rowLine = line;
    } else if (char === '"') {
      if (field !== '') throw new Error(`CSV 第 ${line} 行：双引号必须位于字段开头。`);
      inQuotes = true;
    } else if (!closedQuote) {
      field += char;
    }
  }
  if (inQuotes) throw new Error(`CSV 第 ${rowLine} 行：双引号未闭合。`);
  if (field !== '' || cells.length > 0 || closedQuote) finishRow();
  if (records.length === 0) throw new Error('CSV 为空，请提供表头和至少一行数据。');
  return records;
}

function validDate(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${label} 必须为 YYYY-MM-DD 日期。`);
  }
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) {
    throw new Error(`${label} 不是有效的日历日期。`);
  }
  return value;
}

function validWindow(window, label) {
  if (!window || typeof window !== 'object') throw new Error(`${label} 必须包含 start 和 end。`);
  const start = validDate(window.start, `${label}.start`);
  const end = validDate(window.end, `${label}.end`);
  if (start > end) throw new Error(`${label} 的开始日期不能晚于结束日期。`);
  return { start, end };
}

function validTimestamp(value, label) {
  if (typeof value !== 'string') throw new Error(`${label} 必须由调用方提供含时区的 ISO 时间。`);
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) throw new Error(`${label} 必须由调用方提供含时区的 ISO 时间。`);
  validDate(match[1], label);
  const [, , hour, minute, second, zone] = match;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59 ||
      (zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59))) {
    throw new Error(`${label} 包含无效的时间或时区。`);
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new Error(`${label} 不是有效的时间。`);
  return timestamp;
}

function requiredText(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`请提供${label}。`);
  return value.trim();
}

export function metricValue(raw, metric, line) {
  const text = raw.trim();
  if (text === '') return null;
  if (!/^\d+(?:\.\d+)?$/.test(text)) {
    throw new Error(`CSV 第 ${line} 行的 ${metric} 必须是非负数，留空才表示缺失。`);
  }
  const value = Number(text);
  if (!Number.isFinite(value) || (COUNT_METRICS.has(metric) && !Number.isSafeInteger(value))) {
    throw new Error(`CSV 第 ${line} 行的 ${metric} 必须是非负${COUNT_METRICS.has(metric) ? '整数' : '数值'}。`);
  }
  if (metric === 'promotion_active' && value !== 0 && value !== 1) {
    throw new Error(`CSV 第 ${line} 行的 promotion_active 只能是 0 或 1。`);
  }
  return value;
}

/** Convert one-store, one-SKU daily CSV into the existing BusinessDataset JSON contract. */
export function buildDatasetFromDailyCsv({
  csvText, storeId, skuId, baselineWindow, anomalyWindow,
  sourceName, sourceUpdatedAt, fetchedAt, synthetic, provenance, caseId,
  allowMissingMetrics = false, selectedDatesOnly = false, scope,
}) {
  const store = requiredText(storeId, '店铺 ID');
  const sku = requiredText(skuId, '商品 SKU');
  const id = requiredText(caseId, '案例 ID');
  const source = requiredText(sourceName, '数据来源名称');
  const baseline = validWindow(baselineWindow, '基线窗口');
  const anomaly = validWindow(anomalyWindow, '异常窗口');
  if (baseline.end >= anomaly.start) throw new Error('基线窗口和异常窗口不能重叠，且基线必须在异常期之前。');
  const updated = validTimestamp(sourceUpdatedAt, 'sourceUpdatedAt');
  const fetched = validTimestamp(fetchedAt, 'fetchedAt');
  if (updated > fetched) throw new Error('sourceUpdatedAt 不能晚于 fetchedAt。');
  if (synthetic !== undefined && typeof synthetic !== 'boolean') throw new Error('synthetic 必须是布尔值。');
  if (provenance !== undefined) requiredText(provenance, '来源说明 provenance');

  const { days, storeId: csvStore, skuId: csvSku } = parseDaily(csvText,allowMissingMetrics === true,scope);
  if (csvStore && store !== csvStore) throw new Error('CSV 中的门店 ID 与填写内容不一致。');
  if (csvSku && sku !== csvSku) throw new Error('CSV 中的商品 SKU 与填写内容不一致。');
  const observations = [];
  let baseDays=0, currentDays=0;
  for (const record of days) {
    const day = record.date;
    if(day>=baseline.start && day<=baseline.end)baseDays++;
    else if(day>=anomaly.start && day<=anomaly.end)currentDays++;
    else if(selectedDatesOnly === true)continue;
    else throw new Error(`CSV 第 ${record.line} 行日期 ${day} 不在基线或异常窗口内。`);
    for (const metric of METRICS) {
      const value = record.values[metric];
      observations.push({
        schemaVersion: 1,
        observationId: `${id}:${metric}:${day}`,
        caseId: id,
        storeId: store,
        skuId: sku,
        observedDate: day,
        metric,
        value,
        unit: METRIC_UNITS[metric],
        source: `${source}:${metric}`,
        sourceUpdatedAt: value === null ? null : sourceUpdatedAt,
        fetchedAt,
        status: value === null ? 'missing' : 'ok',
      });
    }
  }
  if(selectedDatesOnly===true && (!baseDays||!currentDays)){
    throw new Error((!baseDays?'对照期':'异常期')+'内没有原始报表记录，请修改日期范围。');
  }
  return {
    diagnosisCase: {
      schemaVersion: 1,
      caseId: id,
      storeId: store,
      skuId: sku,
      baselineWindow: baseline,
      anomalyWindow: anomaly,
    },
    observations,
    ...(synthetic === undefined ? {} : { synthetic }),
    ...(provenance === undefined ? {} : { provenance: provenance.trim() }),
  };
}

const aliases = new Map([
  ['日期','date'],['成交件数','units_sold'],['访客数','visitors'],['支付订单数','paid_orders'],
  ['可售库存','stock_on_hand'],['商品价格','price'],['促销标记','promotion_active'],
  ['门店id','store_id'],['店铺id','store_id'],['storeid','store_id'],
  ['商品sku','sku_id'],['sku','sku_id'],['skuid','sku_id'],
]);
function groupDaily(text,partial) {
  const records=parseCsv(text);
  const headers=records[0].cells.map(cell=>{
    const key=cell.trim().toLowerCase();
    return aliases.get(key.replaceAll(' ',''))??key;
  });
  if (new Set(headers).size !== headers.length) throw new Error('CSV 表头存在重复列名，请检查中英文同义列。');
  const missing=(partial?['date','units_sold']:REQUIRED_HEADERS).filter(h=>!headers.includes(h));
  if (missing.length)throw new Error('CSV 缺少必需表头：'+missing.join('、')+'。'+
    (!partial&&!missing.includes('units_sold')&&!missing.includes('date')?'仅做部分指标诊断时，请先勾选允许缺列。':''));
  if (records.length === 1) throw new Error('CSV 只有表头，请至少添加一日数据。');
  const column=Object.fromEntries(headers.map((name,i)=>[name,i]));
  const missingMetrics=METRICS.filter(m=>!headers.includes(m));
  const groups=new Map();
  function identifier(row,name,label){
    if(!Object.hasOwn(column,name))return undefined;
    const value=row.cells[column[name]].trim();
    if(!value||value.length>128||/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value)){
      throw new Error('CSV 第 '+row.line+' 行的'+label+'须为 1 至 128 个字符，不能包含控制字符。');
    }
    return value;
  }
  for(const row of records.slice(1)){
    if(row.cells.length!==headers.length){
      throw new Error('CSV 第 '+row.line+' 行有 '+row.cells.length+' 列，表头要求 '+headers.length+' 列。');
    }
    const storeId=identifier(row,'store_id','门店 ID');
    const skuId=identifier(row,'sku_id','商品 SKU');
    const key=JSON.stringify([storeId,skuId]);
    if(!groups.has(key))groups.set(key,{storeId,skuId,records:[]});
    groups.get(key).records.push(row);
  }
  return {groups,column,missingMetrics};
}

export function dailyCsvScopes(text){
  return [...groupDaily(text,true).groups.values()].map(({storeId,skuId,records})=>
    ({storeId,skuId,rows:records.length}));
}

function parseDaily(text,partial,selection) {
  const {groups,column,missingMetrics}=groupDaily(text,partial);
  if(!selection && groups.size!==1)throw new Error('CSV 包含多家门店或多个商品，请先选择门店和 SKU。');
  const scope=selection ? groups.get(JSON.stringify([selection.storeId,selection.skuId])) : groups.values().next().value;
  if(!scope||selection&&(scope.storeId!==selection.storeId||scope.skuId!==selection.skuId)){
    throw new Error('当前选择与 CSV 不匹配，请重新选择门店和 SKU。');
  }
  return readDailyGroup(scope,column,missingMetrics);
}

function readDailyGroup(scope,column,missingMetrics){
  const seen=new Set();
  let emptyCells=0;
  const days=scope.records.map(({cells,line})=>{
    const date=validDate(cells[column.date].trim(),`CSV 第 ${line} 行 date`);
    if(seen.has(date))throw new Error(`CSV 第 ${line} 行日期 ${date} 重复；每行只能代表一天。`);
    seen.add(date);
    const values={};
    for(const metric of METRICS){
      if(!Object.hasOwn(column,metric)){values[metric]=null;continue;}
      const value=metricValue(cells[column[metric]],metric,line);
      if(value===null)emptyCells++;
      values[metric]=value;
    }
    return {line,date,values};
  });
  days.sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:0);
  return {days,storeId:scope.storeId,skuId:scope.skuId,missingMetrics,emptyCells};
}

/** Local two-week screening. No missing-day estimates or per-product moving goalposts. */
export function csvPriorities(text) {
  const {groups,column,missingMetrics}=groupDaily(text,true);
  const excluded={earlier:0,gaps:0,zero:0,invalid:0};
  const candidates=[],tails=[],scopes=[];
  let end=null;
  for(const [index,scope] of [...groups.values()].entries()){
    const {storeId,skuId,records}=scope;
    scopes.push({storeId,skuId,rows:records.length});
    if(groups.size===1)continue;
    try{
      const {days}=readDailyGroup(scope,column,missingMetrics);
      const tail=days.slice(-14);
      const latest=tail.at(-1).date;
      if(!end||latest>end)end=latest;
      tails.push({index,storeId,skuId,tail,latest});
    }catch{excluded.invalid++}
  }
  const start=end&&new Date(Date.parse(end)-13*86400000).toISOString().slice(0,10);
  for(const {index,storeId,skuId,tail,latest} of tails){
    if(latest!==end){excluded.earlier++;continue;}
    if(tail.length!==14||tail[0].date!==start||tail.some(d=>d.values.units_sold===null)){
      excluded.gaps++;continue;
    }
    const sum=rows=>rows.reduce((n,row)=>n+row.values.units_sold,0);
    const before=sum(tail.slice(0,7)),after=sum(tail.slice(7));
    if(!Number.isSafeInteger(before+after)){excluded.invalid++;continue;}
    if(!before){excluded.zero++;continue;}
    const delta=before-after;
    if(BigInt(delta)*10n>=BigInt(before))candidates.push({index,skuId,storeId,before,after,delta});
  }
  const compare=(a='',b='')=>a===b?0:a<b?-1:1;
  // Equal lost units and a smaller positive baseline imply a greater decline ratio.
  candidates.sort((a,b)=>b.delta-a.delta||a.before-b.before||compare(a.storeId,b.storeId)||compare(a.skuId,b.skuId));
  const total=groups.size;
  const comparable=groups.size===1?0:total-Object.values(excluded).reduce((n,k)=>n+k,0);
  return {start,end,total,comparable,excluded,candidates,scopes};
}

export function previewDailyCsv(text,scope) {
  const {days, ...details}=parseDaily(text,true,scope);
  const dates=days.map(x=>x.date);
  const start=dates[0],end=dates.at(-1);
  const between=(a,b)=>(Date.parse(b)-Date.parse(a))/86400000+1;
  const recent=dates.slice(-14);
  const suggestion=recent.length===14 && between(recent[0],end)===14
    ? {baselineWindow:{start:recent[0],end:recent[6]},anomalyWindow:{start:recent[7],end},excluded:dates.length-14}
    : null;
  return {start,end,days:dates.length,gaps:between(start,end)-days.length,...details,suggestion};
}

export async function dailyCaseId(text,store,sku,scope,windows) {
  // Hash selected measurements only, never the raw export, line numbers or extra columns.
  const included=(date,w)=>date>=w.start&&date<=w.end;
  const days=parseDaily(text,true,scope).days
    .filter(({date})=>!windows||included(date,windows.baselineWindow)||included(date,windows.anomalyWindow))
    .map(({date,values})=>[date,...METRICS.map(metric=>values[metric])]);
  const encoded=new TextEncoder().encode(JSON.stringify([store,sku,days]));
  const digest=await crypto.subtle.digest('SHA-256',encoded);
  return 'csv-'+Array.from(new Uint8Array(digest,0,16),n=>n.toString(16).padStart(2,'0')).join('');
}
