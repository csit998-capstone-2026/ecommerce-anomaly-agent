// The store workflow is read-only and runs on file:// as well as a static site.
// Keep the original daily CSV fields first. The remaining columns are optional.
(function () {
  'use strict';
  const fields = ['date', 'units_sold', 'paid_orders', 'visitors', 'stock_on_hand',
    'price', 'promotion_active', 'store_id', 'sku_id', 'name', 'campaign', 'warehouse',
    'coupon_attempts', 'coupon_failed', 'change_date', 'note'];
  const headers = ['日期', '成交件数', '支付订单数', '访客数', '可售库存', '商品价格', '促销标记',
    '门店ID', '商品SKU', '商品名称', '活动ID', '仓库ID', '用券尝试数', '用券失败数', '规则生效日', '客服记录'];
  const day = (date, offset) => new Date(Date.parse(date) + offset * 86400000).toISOString().slice(0, 10);
  const dateOK = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
    && day(value, 0) === value;
  const n = (row, label, required = false) => {
    const value = row[label];
    if (value === '' || value === undefined) {
      if (required) throw Error('缺少成交件数，空白不能当作零销量');
      return null;
    }
    if (!/^\d+(\.\d+)?$/.test(value) || +value > 1e9
        || (label !== 'price' && !Number.isSafeInteger(+value))) throw Error('请检查' + headers[fields.indexOf(label)]);
    return +value;
  };

  // Aligned with the daily report reader in web/daily-csv.js. Quoted commas,
  // escaped quotes and line breaks in customer notes are part of a field.
  function parse(text) {
    const result = [];
    let row = [], part = '', inQuote = false, closed = false;
    const data = text.replace(/^\uFEFF/, '') + '\n';
    for (let i = 0; i < data.length; i++) {
      const c = data[i];
      if (inQuote) {
        if (c !== '"') part += c;
        else if (data[i + 1] === '"') { part += '"'; i++; }
        else { inQuote = false; closed = true; }
      } else if (c === ',' || c === '\n' || c === '\r') {
        row.push(part.trim());
        part = '';
        closed = false;
        if (c !== ',') {
          if (row.some(Boolean)) result.push(row);
          row = [];
          if (c === '\r' && data[i + 1] === '\n') i++;
        }
      } else if (c === '"' && !part && !closed) inQuote = true;
      else if (c === '"' || (closed && c.trim())) throw Error('CSV 引号位置有误，请按模板重新导出。');
      else part += c;
    }
    if (inQuote || result.length < 2) throw Error('CSV 内容不完整，请检查表头和引号。');
    return result;
  }

  function readCSV(text) {
    if (text.length > 5 * 1024 * 1024) throw Error('文件过大，请选择不超过 5 MB 的日报。');
    const [header, ...records] = parse(text);
    const keys = header.map(value => fields[headers.indexOf(value)] || value);
    if (new Set(keys).size !== keys.length) throw Error('存在重复列，请检查表头。');
    for (const key of ['date', 'units_sold', 'store_id', 'sku_id']) {
      if (!keys.includes(key)) throw Error('缺少必填列「' + headers[fields.indexOf(key)] + '」。');
    }
    const seen = new Set();
    const items = new Map();
    let shop = '', end = '';
    for (const [i, cells] of records.entries()) {
      try {
        if (cells.length !== keys.length) throw Error('字段数量与表头不符');
        const r = Object.fromEntries(keys.map((k, j) => [k, cells[j]]));
        if (!dateOK(r.date)) throw Error('日期请使用 YYYY-MM-DD');
        if (!r.store_id || !r.sku_id) throw Error('门店或 SKU 为空');
        if (shop && shop !== r.store_id) throw Error('请一次导入一家店铺');
        if (cells.some(c => c.length > 1000)) throw Error('单个字段超过 1,000 字符');
        shop = r.store_id;
        if (r.date > end) end = r.date;
        const key = JSON.stringify([r.sku_id, r.date]);
        if (seen.has(key)) throw Error('同一商品在同一天有多条记录');
        seen.add(key);
        if (r.change_date && !dateOK(r.change_date)) throw Error('无效的规则生效日');
        const product = items.get(r.sku_id) || {id:r.sku_id, name:r.name || r.sku_id, rows:[]};
        if (items.size >= 500 && !items.has(r.sku_id)) throw Error('每次最多分析 500 款商品');
        const attempts = n(r, 'coupon_attempts'), failed = n(r, 'coupon_failed');
        if ((attempts == null) !== (failed == null) || failed > attempts) throw Error('用券失败数和尝试数不匹配');
        const promo = n(r, 'promotion_active');
        if (promo != null && promo > 1) throw Error('促销标记仅允许 0、1 或空白');
        product.rows.push({
          date:r.date, units:n(r,'units_sold', true), orders:n(r,'paid_orders'), visits:n(r,'visitors'),
          stock:n(r,'stock_on_hand'), price:n(r,'price'), promo,
          offer:r.campaign || '', warehouse:r.warehouse || '', attempts, failed,
          change:r.change_date || '', note:r.note || ''
        });
        items.set(product.id, product);
      } catch (error) {
        throw Error('第 ' + (i+2) + ' 条记录 · ' + error.message);
      }
    }
    for (const item of items.values()) {
      item.rows = item.rows.filter(r => r.date >= day(end,-13)).sort((a,b) => a.date.localeCompare(b.date));
      if (item.rows.length !== 14) throw Error(item.id + ' 最近 14 个自然日的销量不完整。缺报请补齐，零销量请填 0。');
    }
    return {shop, end, sample:false, products:[...items.values()]};
  }

  function split(total, weights) {
    const sum = weights.reduce((a,b) => a+b, 0);
    let prev = 0, running = 0;
    return weights.map(w => {
      running += w;
      const position = Math.round(running * total / sum);
      const v = position - prev;
      prev = position;
      return v;
    });
  }

  // Fictional merchandising ledger, without an answer key. Both screens
  // derive their numbers from these rows, including the comparison cohorts.
  function demo() {
    const end = '2026-06-14';
    const names = ['星云降噪耳机 Pro','极光智能手表 S3','曜影机械键盘 K75','云帆便携音箱 Mini','光屿平板电脑 11',
      '月白无线鼠标 M2','原野运动相机','微光头戴耳机 Air','晴川护眼显示器','远帆便携充电宝',
      '夜航游戏手柄','星环无线充电座','白川轻薄笔记本','弧光智能音箱','青禾蓝牙耳夹',
      '云端摄像头 2K','拾音领夹麦克风','流光手写笔','极昼键盘掌托','悦动智能手环',
      '晨雾蓝牙耳机 Lite','风行运动手表','澜声桌面音箱','晴空无线键盘','星瀚氮化镓充电器'];
    const family = ['数据线','快充头','键盘','无线耳机','音箱','转接器','鼠标','支架','手表','移动电源'];
    const volume = split(5000,[48,43,39,37,33,30,29,28,27,26,24,22,21,20,19,18,17,16,15,14]);
    const mild = volume.slice(16).map(x=>Math.round(x*.82));
    const sale = split(2800-mild.reduce((s,x)=>s+x,0),volume.slice(0,16).map((x,i)=>x*(.45+i%4*.04))).concat(mild);
    const before = volume.concat([535,465,415,355,230],Array(75).fill(40));
    const after = sale.concat([207,186,172,170,165],Array(75).fill(44));
    // The fifth item in the warehouse group is also affected, with stock still available.
    const products = before.map((total,i) => {
      const warehouse = i>=20 && i<25, offer = i<20;
      const weights = [101,116,106,126,117,143,135].map((v,j)=>v+(i*17+j*13)%15);
      const prev = split(total,weights);
      const now = split(after[i], offer
        ? [104,110,74,57,63,51,56].map((v,j)=>v+(i+j)%7)
        : warehouse && i<24 ? [100,90,55,0,0,0,0]
        : warehouse ? [60,55,45,29,23,18,16] : weights);
      const rows = prev.concat(now).map((units,k) => {
        const t=k%7, curr=k>=7, late=k>=9;
        const stockout=warehouse && i<24 && k>=10;
        const notes={ '0/9':'顾客反馈，页面显示的满减券在结算时不可用。', '1/10':'客服记录，订单达到原门槛，但提示优惠券不可用。',
          '5/11':'客服记录，有用户反馈结算无法抵扣。','20/10':'仓库日志，东区库位无可售库存。','21/11':'顾客反馈，收货地区显示暂时无货。' };
        const attempts = offer ? 50 : null;
        return {date:day(end,k-13), units, orders:Math.round(units*.86),
          visits:Math.round(prev[t]*12*(warehouse && k === 9 ? .65 : 1)),
          stock:stockout?0:120+prev[t]*2, price:Math.round(129+((i+1)*57)%780),
          promo:offer?1:0, offer:offer?'年中满减':'', warehouse:warehouse?'华东一仓':'',
          attempts, failed:offer?(late?((i+t)%4+23):1):null,
          change:offer&&curr?'2026-06-10':'', note:notes[i+'/'+k] || ''};
      });
      return {id:'SKU-'+(1001+i),name:names[i] || ('云序 '+family[i%10]+' '+(i+1)),rows};
    });
    return {shop:'青禾数码旗舰店',end,sample:true,products};
  }

  function exportCSV(data) {
    const quote = value => '"' + String(value??'').replaceAll('"','""') + '"';
    const body = data.products.flatMap(p=>p.rows.map(r=>[r.date,r.units,r.orders,r.visits,r.stock,r.price,
      r.promo,data.shop,p.id,p.name,r.offer,r.warehouse,r.attempts,r.failed,r.change,r.note].map(quote).join(',')));
    return '\uFEFF'+[headers.join(','),...body].join('\r\n');
  }
  globalThis.StoreData = Object.freeze({demo,readCSV,day,exportCSV});
})();
