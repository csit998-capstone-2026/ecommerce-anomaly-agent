// View templates only. Data read from a file or typed into the question field
// is escaped at every HTML boundary. Use numeric indices for row actions.
(function () {
  'use strict';
  const esc = s => String(s??'').replace(/[&<>"']/g,c=>({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[c]);
  const fmt=n=>n==null?'—':n.toLocaleString('en-US');
  const signed=n=>(n>0?'+':n<0?'−':'')+fmt(Math.abs(n));
  const pct=n=>n==null?'—':(n*100).toFixed(1)+'%';
  const md=s=>s?s.slice(5).replace('-','/'):'待核对';
  const interval=days=>md(days[0])+' – '+md(days.at(-1));
  const color=n=>n>0?'gain':n<0?'loss':'';
  const icon=(name,size=17)=>`<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${StoreIcons[name]}</svg>`;
  const chip=(label,tone='')=>`<span class="chip ${tone}">${esc(label)}</span>`;
  const more=(key,label='查看详情')=>`<button class="link" data-action="${key}">${label}${icon('chevron-right',14)}</button>`;
  const blank=msg=>`<div class="empty">${icon('circle-check',23)}${esc(msg)}</div>`;
  const select=(key,label,choices,value)=>`<label class="select">${icon(key==='span'?'calendar-days':'sliders-horizontal',16)}
    <select aria-label="${label}" data-select="${key}">${choices.map(([n,t])=>`<option value="${n}" ${n===value?'selected':''}>${esc(t)}</option>`).join('')}</select>${icon('chevron-down',14)}</label>`;
  const button=(name,key,style='',glyph='')=>`<button class="btn ${style}" data-action="${key}">${glyph?icon(glyph,16):''}${esc(name)}</button>`;
  const modules=[
    {name:'异常检测与触发',owner:'Zheng Sitian',symbol:'scan-search',
      question:'哪些商品值得一起调查？',basic:'单品销量下降至少 30% 即触发。',
      method:'根据历史波动调节单品阈值。相同活动或仓库中多款商品同步下降时，保留跌幅较小但方向一致的商品。',
      measure:'触发诊断的商品',unit:'款',boundary:'覆盖数量增加不等于准确率提高。需用独立标注核验漏报率与误报率。'},
    {name:'任务规划与动态调度',owner:'Yan Zhuo',symbol:'network',
      question:'多少次查询可以共享？',basic:'每款商品独立读取日报、关联快照，再比较两期指标。',
      method:'同店、同时间窗、同一活动或仓库的快照只读一次。每轮从依赖已满足的任务中，优先分配涉及较多少卖件数的任务。',
      measure:'计划任务总数',unit:'个',boundary:'按同一工作量构图。任务数和逻辑轮次不能换算为线上时延。局部恢复仅展示影响范围。'},
    {name:'上下文管理',owner:'Yan Han',symbol:'layers',
      question:'相同预算能保留多少商品的证据？',basic:'按商品顺序放入完整片段，下一条超出预算时停止。',
      method:'先保护反证、原文线索和各组代表，再保留带 SKU 的短摘要。剩余空间按少卖件数和补充细节的成本分配。',
      measure:'上下文覆盖商品',unit:'款',boundary:'两种方法使用相同字符上限。按 Unicode 字符计数，每条含一个分隔符。未测量模型 Token 或回答准确率。'},
    {name:'异常原因分析与排序',owner:'Li Yiheng',symbol:'scale',
      question:'哪些候选得到了另一类证据？',basic:'只用访客、支付、库存、价格及优惠变化生成候选。',
      method:'将样例中预先标注的文本线索与数字匹配，按证据覆盖度调整两路权重。晚于起跌日的事件在排序中降权。',
      measure:'附原文的候选',unit:'项',boundary:'文本可追溯性与归因正确性是两个指标。前端不训练权重、不调用模型。导入记录仅供人工核对。'},
    {name:'结论核验与定向补查',owner:'Li Zhen',symbol:'shield-check',
      question:'补查是否消除了关键时间缺口？',basic:'直接对初次排序进行核验，遇到缺失时间就保留疑点。',
      method:'按线索得分、涉及的销量差与查询成本选择下一条规则日志。核对规则生效日与首次下跌的先后，再排序、再核验。',
      measure:'未核对的规则日期',unit:'项',boundary:'仅在本地快照内补查。每组日志消耗一个演示预算单位，补齐日期仍不能证明因果。'}
  ];

  function top(s) {
    const pages=[['overview','layout-dashboard','店铺诊断'],['flow','workflow','诊断过程'],['compare','chart-column-big','创新与对比']];
    return `<div class="wrap mast">
      <a class="brand" href="#overview"><span>${icon('chart-no-axes-combined',23)}</span>商流诊断</a>
      <nav aria-label="主导航">${pages.map(([id,glyph,label])=>`<a href="#${id}" ${s.view===id?'aria-current="page"':''}>${icon(glyph)}${label}</a>`).join('')}</nav>
      <button class="source" data-action="data" aria-label="选择店铺数据">${icon('store',18)}<span class="shop-name">${esc(s.data.shop)}</span>${chip(s.data.sample?'合成示例':'本地 CSV',s.data.sample?'amber':'teal')}${icon('chevron-down',15)}</button>
    </div>`;
  }

  function heading(title,sub,actions){
    return `<div class="section-title"><div><h1>${title}</h1><p>${sub}</p></div><div class="actions">${actions}</div></div>`;
  }

  function question(s){
    const opts=[[7,'近 7 天'],[3,'近 3 天']];
    return `<form id="question">
      <div class="prompt">${icon('sparkles',22)}<input aria-label="店铺诊断问题" aria-describedby="question-error" value="${esc(s.question)}" maxlength="150" placeholder="为什么最近 7 天的销量下降了？" required>
      <div class="prompt-actions">${select('span','分析时段',opts,s.params.span)}
      <button class="btn primary" type="submit">开始诊断${icon('arrow-right')}</button></div></div>
      <p id="question-error" class="error" role="alert" hidden></p>
    </form>`;
  }

  function chart(r){
    const width=660, top=15,bottom=182,start=49,end=643;
    const peak=Math.max(1,...r.live,...r.ref);
    const step=Math.pow(10,Math.floor(Math.log10(peak/4)));
    const unit=Math.max(1,Math.ceil(peak/4/step*2)*step/2);
    const max=unit*4;
    const x=i=>start+i*(end-start)/(r.span-1);
    const y=n=>bottom-n/max*(bottom-top);
    const points=list=>list.map((v,i)=>x(i)+','+y(v)).join(' ');
    const circles=(list,cls)=>list.map((v,i)=>`<circle class="${cls}" cx="${x(i)}" cy="${y(v)}" r="4.3"/>`).join('');
    return `<div class="chart" aria-label="每日销量对照">
      <svg role="img" aria-label="${r.span} 天销量趋势，本期 ${r.live.join('、')} 件，对照期 ${r.ref.join('、')} 件" viewBox="0 0 660 214" preserveAspectRatio="none">
        <defs><linearGradient id="under-line" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#3366ed" stop-opacity=".17"/><stop offset="1" stop-color="#3366ed" stop-opacity=".012"/></linearGradient></defs>
        ${Array.from({length:5},(_,i)=>`<path d="M${start} ${y(unit*i)}H${end}" class="gridline"/><text x="39" y="${y(unit*i)+4}" text-anchor="end">${unit*i>9999?(unit*i/1000).toFixed(1)+'k':fmt(unit*i)}</text>`).join('')}
        <polygon points="${start},${bottom} ${points(r.live)} ${end},${bottom}" fill="url(#under-line)"/>
        <polyline points="${points(r.ref)}" class="prev-series"/>${circles(r.ref,'prev-dot')}
        <polyline points="${points(r.live)}" class="live-series"/>${circles(r.live,'live-dot')}
        ${r.dates.map((d,i)=>`<text x="${x(i)}" y="206" text-anchor="middle">${md(d)}</text>`).join('')}
      </svg>
      ${r.dates.map((d,i)=>`<button aria-label="${md(d)} 日销量 ${fmt(r.live[i])} 件，对照 ${fmt(r.ref[i])} 件" class="hit" style="left:${i===0?0:x(i-.5)/width*100}%;right:${i===r.span-1?0:100-x(i+.5)/width*100}%"><span class="tip ${i===0?'start':i===r.span-1?'end':''}">${md(d)}　${fmt(r.live[i])} 件<br>${md(r.comparison[i])}　${fmt(r.ref[i])} 件</span></button>`).join('')}
      </div>`;
  }

  function metrics(r) {
    return `<section class="panel trend">
      <div class="panel-top"><h2>销量走势</h2><div class="legend"><i></i>本期 <i></i>对照期</div></div>
      <div class="metrics">
        <div><small>本期销量 <em>· 件</em></small><b>${fmt(r.current)}</b> ${r.fall==null?chip('无基准'):chip((r.loss>0?'↓ ':r.loss<0?'↑ ':'')+pct(Math.abs(r.fall)),r.loss>0?'rose':r.loss<0?'teal':'')}</div>
        <div><small>净变化 <em>· 件</em></small><b class="${color(-r.loss)}">${signed(-r.loss)}</b></div>
        <div><small>异常商品 <em>· 款</em></small><b>${r.flagged.length}</b><span class="unit"> / ${r.items.length}</span></div>
      </div>
      ${chart(r)}
      <details class="day-table"><summary>逐日数据</summary><div class="scroll"><table><thead><tr><th>本期</th><th>销量</th><th>对照日</th><th>销量</th><th>差额</th></tr></thead><tbody>
      ${r.dates.map((d,i)=>`<tr><td>${md(d)}</td><td>${fmt(r.live[i])}</td><td>${md(r.comparison[i])}</td><td>${fmt(r.ref[i])}</td><td>${signed(r.live[i]-r.ref[i])}</td></tr>`).join('')}
      </tbody></table></div></details></section>`;
  }

  const status = c=>c.late?'后续变化':c.atBoundary?'首日已下跌':c.supported?'时间吻合':'待核实';
  const advice = {
    coupon:'核对门槛、适用范围和失败原因码。',stock:'对照断货前后的可售记录，确认补货时间。',
    visits:'按渠道拆分访客，核对投放与入口变化。',orders:'核查支付失败记录和每单件数。',
    price:'检查价格生效时间及受影响的商品。',promo:'核对促销的停止时间和覆盖范围。'
  };
  function lead(g,r) {
    const entries=r.review.ranked.filter(c=>c.group===g);
    return entries.find(c=>c.supported) || entries.find(c=>c.late) || entries[0];
  }
  function takeaway(g,r){
    const c=lead(g,r);
    if(!c)return '缺少可交叉核对的明细，暂缓归因。';
    const tail=c.late?'晚于起跌日，不能解释最初下跌。':c.atBoundary?'窗口首日已下降，需回看更早记录。':!c.supported?'时间关系待核实。':c.key==='coupon'?'规则生效不晚于起跌日，建议复核用券门槛。':advice[c.key];
    return c.reason+'。'+tail;
  }
  function summary(r){
    const topGroups=r.groups.slice(0,2);
    const groupsDelta=topGroups.reduce((s,g)=>s+g.loss,0);
    const other=groupsDelta-r.loss;
    return `<section class="panel insights"><div class="panel-top"><h2>${icon('sparkles',19)}诊断摘要</h2><a class="link" href="#flow/M5">核验记录 ${icon('arrow-up-right',15)}</a></div>
      ${!topGroups.length?blank('暂无商品达到触发条件。可在诊断过程检查各商品的变化。'):`
      <p class="intro">${r.loss>0?'重点关注':'全店销量未下降，仍需关注'} <strong>${topGroups.reduce((s,g)=>s+g.items.length,0)} 款</strong>商品，合计少卖 <strong>${fmt(groupsDelta)} 件</strong>。</p>
      <div class="findings">${topGroups.map(g=>`<button class="finding" data-action="group:${g.id}">
        <span class="tile ${g.type}">${icon(g.type==='offer'?'ticket-percent':g.type==='warehouse'?'warehouse':'package',19)}</span>
        <span><span class="finding-title"><strong>${esc(g.label)}</strong><small>${g.items.length} 款</small><b>−${fmt(g.loss)} 件</b>${icon('chevron-right',15)}</span>
        <span class="muted">${esc(takeaway(g,r))}</span></span></button>`).join('')}</div>
      <div class="offset">其余 ${r.items.length-topGroups.reduce((s,g)=>s+g.items.length,0)} 款商品合计 <b class="${color(other)}">${signed(other)} 件</b></div>`}
      <a class="see-flow" href="#flow/M1">${icon('workflow',16)}查看完整诊断过程 ${icon('arrow-right',16)}</a></section>`;
  }

  function productIcon(p){
    const match=[[/耳机|耳夹/,'headphones'],[/手表|手环/,'watch'],[/键盘/,'keyboard'],[/音箱/,'speaker'],[/鼠标/,'mouse'],[/相机/,'camera'],[/平板/,'tablet'],[/笔记本/,'laptop'],[/显示器/,'monitor'],[/数据线/,'cable']].find(([re])=>re.test(p.name));
    return icon(match?.[1]||'package',18);
  }
  function chartlet(p) {
    const values=p.live.map(row=>row.units);
    const lo=Math.min(...values),hi=Math.max(...values);
    const pts=values.map((v,i)=>i*78/(values.length-1)+','+(21-17*(v-lo)/(hi-lo||1))).join(' ');
    return `<svg class="mini" viewBox="-1 0 80 24" role="img" aria-label="逐日售出 ${values.join('、')}"><polyline fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" points="${pts}"/></svg>`;
  }

  function table(s){
    const r=s.report;
    const data=s.filter==='all'?r.items:s.filter==='alert'?r.flagged:r.groups.find(g=>String(g.id)===s.filter)?.items||[];
    const rows=data.filter(p=>(p.name+' '+p.id).toLowerCase().includes(s.search.toLowerCase().trim()))
      .sort((a,b)=>(b[s.sort]||0)-(a[s.sort]||0));
    const pages=Math.max(1,Math.ceil(rows.length/6)), page=Math.min(pages,s.page);
    const visible=rows.slice((page-1)*6,page*6);
    return `<div class="scroll"><table class="products"><thead><tr><th>商品 / SKU</th><th>关联范围</th><th>对照期销量</th><th>本期销量</th>
      <th aria-sort="ascending"><button data-action="sort" title="${s.sort==='loss'?'改按变化率升序排列':'改按变化量升序排列'}">${s.sort==='loss'?'变化量':'变化率'} ${icon('arrow-down-wide-narrow',14)}</button></th><th>${r.span} 日走势</th><th>明细</th></tr></thead><tbody>
      ${visible.map(p=>`<tr><td><button class="product" data-action="product:${r.items.indexOf(p)}"><span class="avatar">${productIcon(p)}</span>
        <span><b>${esc(p.name)}</b><small>${esc(p.id)}</small></span></button></td>
        <td>${chip(p.type==='solo'?(p.flag?'单品核查':'独立商品'):p.label,p.type==='offer'?'blue':p.type==='warehouse'?'amber':'')}</td>
        <td>${fmt(p.base)}</td><td class="strong">${fmt(p.current)}</td>
        <td class="${color(-p.loss)}"><b>${signed(-p.loss)}</b> <span>${p.fall==null?'无基准':pct(-p.fall)}</span></td>
        <td class="${color(-p.loss)}">${chartlet(p)}</td>
        <td>${more('product:'+r.items.indexOf(p),'证据')}</td></tr>`).join('')}
      </tbody></table></div>${!visible.length?blank('没有匹配的商品。'):''}
      <div class="pager"><span>共 ${rows.length} 款商品</span><span>
        <button data-action="prev" aria-label="上一页" ${page===1?'disabled':''}>${icon('chevron-left',15)}</button>
        ${page} / ${pages}
        <button data-action="next" aria-label="下一页" ${page===pages?'disabled':''}>${icon('chevron-right',15)}</button></span></div>`;
  }

  function overview(s) {
    const r=s.report;
    const filters=[['alert','异常商品 · '+r.flagged.length],['all','全部商品 · '+r.items.length],...r.groups.map(g=>[String(g.id),g.label+' · '+g.items.length])];
    return heading('店铺销量诊断','本期 '+interval(r.dates)+' <span class="divider">/</span> 对照期 '+interval(r.comparison),
      button('导入数据','data','','file-up')+button('导出报告','download','','download'))+question(s)+`
      <div class="overview-grid">${metrics(r)}${summary(r)}</div>
      <section class="panel list"><div class="panel-top"><h2>商品明细</h2><div class="actions">
        <label class="search">${icon('search',16)}<input id="sku-search" aria-label="搜索商品或 SKU" placeholder="搜索商品或 SKU" value="${esc(s.search)}"></label>
        ${select('filter','商品筛选',filters,s.filter)}</div></div>
        <div id="products-table">${table(s)}</div>
      </section>`;
  }

  function steps(s) {
    return `<nav class="steps" aria-label="五个模块">${modules.map((m,i)=>`
      <a href="#${s.view}/M${i+1}" aria-label="M${i+1} ${m.name}" ${s.step===i?'aria-current="step"':''}>
        <span>M${i+1}</span><strong>${m.name}</strong></a>`).join('')}</nav>`;
  }
  const stats=items=>`<div class="stats">${items.map(([label,value])=>`<div><small>${label}</small><strong>${value}</strong></div>`).join('')}</div>`;
  const note=msg=>`<div class="note">${icon('info',16)}<span>${msg}</span></div>`;
  const rows=(headers,body)=>`<div class="scroll"><table><thead><tr>${headers.map(t=>`<th>${t}</th>`).join('')}</tr></thead>
    <tbody>${body.map(line=>`<tr>${line.map(cell=>`<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  const total=(list,key)=>list.reduce((n,p)=>n+p[key],0);
  const flag=p=>p.single?'单品触发':p.collective?'群组补入':'未触发';
  function detection(r) {
    const extra=r.flagged.filter(p=>!p.single).length;
    return stats([['扫描商品',r.items.length+' 款'],['单品触发',(r.flagged.length-extra)+' 款'],['群组补入',extra+' 款'],['送交规划',r.flagged.length+' 款']])+
      `<h3>异常分组</h3>${r.groups.length?rows(['关联范围','商品','上周同期','本期','少卖件数','首次明显下跌','触发证据'],r.groups.map(g=>[
        esc(g.label),g.items.length+' 款',fmt(g.a.units),fmt(g.b.units),`<b class="loss">${fmt(g.loss)}</b>`,g.onset?md(g.onset):'未达到',more('group:'+g.id,'查看商品')])):blank('未发现需继续诊断的商品。')}
      <details><summary>查看每款商品的阈值与触发依据</summary>
      ${rows(['商品 SKU','本期销量','下降比例','自适应阈值','是否触发','明细'],r.items.map((p,i)=>[esc(p.id),fmt(p.current),pct(p.fall),pct(p.threshold),flag(p),more('product:'+i,'证据')]))}</details>
      ${note('单品至少少卖 5 件，跌幅达到按历史波动计算的 16%–50% 阈值。同组至少 3 款且占比达 60% 的商品跌幅达到 10% 并少卖至少 3 件，则将这些商品一并送查。起跌日指组内总销量首次比上周同日少至少 20% 的日期。')}`;
  }

  const slots=[[1,'1 个执行位'],[3,'3 个执行位'],[6,'6 个执行位']];
  const budgets=[[320,'320 字符'],[640,'640 字符'],[1280,'1,280 字符']];
  const limits=[[0,'不补查'],[1,'最多 1 次'],[2,'最多 2 次']];
  function control(s){
    return ['',select('slots','并行任务上限',slots,s.params.slots),select('budget','上下文预算',budgets,s.params.budget),'',
      select('limit','补查预算',limits,s.params.limit)][s.step];
  }
  function plan(s){
    const r=s.report, a=r.schedule;
    if(!a.nodes.length)return blank('没有触发商品，无需安排查询。');
    const p=r.flagged[s.selected]||r.flagged[0];
    const job=a.nodes.find(n=>n.id==='compare/'+p.id);
    const findJob=id=>a.nodes.find(n=>n.id===id);
    const daily=findJob('sku/'+p.id);
    const source=findJob(job.deps.find(id=>id.startsWith('scope/'))) || daily;
    const affected=StoreDiagnosis.affected(a,source.id);
    const related=source.products.find(id=>id!==p.id);
    const examples=related?[p.id,related]:[p.id];
    const inputs=related?[daily,source,findJob('sku/'+related)]:job.deps.map(findJob);
    const outputs=examples.map(id=>findJob('compare/'+id));
    const node=n=>{
      const compare=n.id.startsWith('compare/');
      const retry=s.impact&&affected.includes(n);
      const shared=n.products.length>1;
      const label=shared?'共享给 '+n.products.length+' 款':esc(n.products[0]);
      return `<div class="node ${compare?'target':''} ${retry?'retry':''}">
        <span>${icon(compare?'chart-line':'database')} ${esc(n.label)}${retry?chip('重跑','amber'):''}</span>
        <small>第 ${n.level} 轮 · ${label}</small></div>`;
    };
    // The two columns have the same height. Draw only edges present in this
    // subgraph. The last column is a hand-off, not an additional M2 job.
    const wires=(from,to,key)=>{
      const paths=from.flatMap((n,i)=>to.map((dest,j)=>{
        if(dest && !dest.deps.includes(n.id))return '';
        const y1=(i+.5)*100/from.length,y2=(j+.5)*100/to.length;
        return `<path d="M0 ${y1} C45 ${y1} 55 ${y2} 96 ${y2}" marker-end="url(#head-${key})"/>`;
      }));
      return `<svg class="wires" aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
        <defs><marker id="head-${key}" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6" fill="#8ca3c7"/></marker></defs>
        ${paths.join('')}</svg>`;
    };
    return stats([['逐款独立规划',a.baseline+' 个'],['合并后任务',a.nodes.length+' 个'],['省去重复读取',a.baseline-a.nodes.length+' 次'],['模拟调度',a.rounds.length+' 轮']])+`
      <div class="panel-top subhead"><h3>任务依赖图 <em>· ${related?'同组 '+source.products.length+' 款，展示其中 2 款':'单品路径'}</em></h3>
        ${select('selected','查看商品路径',r.flagged.map((item,i)=>[i,item.id+' · '+item.name]),s.selected)}</div>
      <div class="dag" style="--levels:${inputs.length}">
        <div class="stack">${inputs.map(node).join('')}</div>${wires(inputs,outputs,'input')}
        <div class="stack">${outputs.map(node).join('')}</div>${wires(outputs,[null],'output')}
        <div class="node"><span>${icon('layers')}M3 证据池</span><small>${esc(p.label)}</small></div></div>
      <div class="recovery"><div><b>如果「${esc(source.label)}」失败</b>
        <p>${s.impact?'只需重跑 '+affected.length+' 个任务，其余 '+(a.nodes.length-affected.length)+' 个结果可复用。':'按依赖关系定位需重跑的任务。'}</p></div>
        ${button(s.impact?'收起范围':'查看恢复范围','impact','','git-fork')}</div>
      ${s.impact?`<div class="trace-box">${affected.map(n=>`<span>${esc(n.label)} · ${n.products.length>1?esc(p.label):esc(n.products[0])}</span>`).join('')}</div>`:''}
      <details><summary>逐轮查看调度顺序与优先级</summary>
      ${rows(['轮次','可执行任务','关联商品','涉及少卖件数'],a.rounds.flatMap((batch,j)=>batch.map(n=>[j+1,esc(n.label),esc(n.products.join('、')),fmt(n.weight)])))}</details>
      ${note('每轮只取依赖已满足的任务，优先处理涉及少卖件数多的任务。每个任务占一轮，调节执行位可重算。图中 M3 为下游，不计入任务数。恢复范围由图计算，未执行真实重试。')}`;
  }

  function context(r){
    const c=r.context;
    if(!c.pool.length)return blank('没有需要整理的商品证据。');
    return stats([['原始片段',fmt(c.chars)+' 字符'],['当前使用',fmt(c.used)+' / '+fmt(c.budget)],['覆盖商品',c.kept.length+' / '+c.pool.length+' 款'],['压缩片段',c.condensed+' 条']])+
      `<h3>送往归因分析的上下文</h3>
      <div class="meter"><i style="width:${pct(c.used/c.budget)}"></i></div>
      <div class="evidence">${c.kept.map(e=>`<div>${chip(e.counter?'反证':e.text?'原文线索':e.body===e.full?'完整明细':'短摘要',e.counter?'amber':e.text?'blue':'')}
        <span>${esc(e.body)}</span>${more('product:'+r.items.findIndex(p=>p.id===e.id),'溯源')}</div>`).join('')||blank('片段均超出预算。')}</div>
      ${note('保留商品编号与两期销量，优先选入反证、原文和各组代表。剩余预算按每个新增字符能补充的证据价值分配。数值汇总独立传递。这里按字符计数，未测量模型 Token。')}`;
  }
  const stateBadge=c=>chip(status(c),c.late?'amber':c.supported?'teal':'');
  function causeRows(r,list,reviewed=false){
    return rows(['候选原因','关联范围','指标得分','文本权重','综合分',reviewed?'核验状态':'时间关系','核对证据'],list.map((c,i)=>[
      `<span class="order">${i+1}</span> ${esc(c.title)}`,esc(c.group.label),c.numericScore,pct(c.weight),
      `<strong class="blue-text">${c.score}</strong> / 100`,reviewed?chip(c.decision,c.late?'amber':c.supported?'teal':''):stateBadge(c),more('group:'+c.group.id,'依据')]));
  }
  function ranking(r){
    const list=r.review.initial, cues=list.flatMap(c=>c.text);
    if(!list.length)return blank('没有足够的指标变化用于排序。');
    return `<div class="branches"><div><h3>${icon('chart-line')}数值分支</h3><p>${r.groups.length} 组商品，按访客、支付、库存、价格和优惠变化生成 ${list.length} 个候选。</p></div>
      <div><h3>${icon('message-square-text')}文本分支</h3><p>${r.sample?'从合成示例匹配 '+cues.length+' 条原文线索，供交叉核对。未调用大模型。':'导入文本保留在商品明细中，需人工核实。文本权重为零。'}</p></div></div>
      <h3>补查前的候选排序</h3>${causeRows(r,list)}
      ${cues.length?`<details><summary>核对文本原文与来源</summary><div class="evidence">${cues.map(e=>`<div>${chip(md(e.text.date),'blue')}<span>${esc(e.text.note)}</span>${more('product:'+r.items.findIndex(p=>p.id===e.id),esc(e.id))}</div>`).join('')}</div></details>`:''}
      ${note('综合分用于安排核验顺序，不代表因果概率。浏览器采用预设初值，按记录覆盖度调整权重。事件晚于起跌日时得分减半。M5 会再次核对时间关系。')}`;
  }

  function verify(r) {
    const v=r.review;
    const notRead=v.spent>=v.limit?'预算不足':'已停止补查';
    return stats([['候选原因',v.ranked.length+' 项'],['待查规则日期',v.candidates.length+' 项'],['已补查',v.spent+' / '+v.limit+' 次'],['剩余日期缺口',v.remaining.length+' 项']])+`
      ${v.candidates.length?`<details class="query-plan"><summary>补查建议与选择依据 · 查看 ${v.candidates.length} 项规则日期缺口</summary>
        ${rows(['活动','下一条只读查询','优先值','成本','门控结果'],v.candidates.map(q=>[
          esc(q.group.label),esc(q.need),fmt(q.value/q.price),q.price,q.allowed?(v.trace.some(t=>t.id===q.id)?'允许并已读取':notRead):esc(q.blocked)]))}
        <p>优先值等于候选得分加 10，乘以少卖件数，再除以查询成本。每轮只选一条有一致记录且预算允许的查询。</p></details>`:''}
      <h3>核验与补查记录</h3>
      <ol class="timeline">
        <li><b>核对销量和起跌日</b><p>${r.base===0?'对照期销量为零，无法计算跌幅。':'全店对照期 '+fmt(r.base)+' 件，本期 '+fmt(r.current)+' 件。'}${v.candidates.length?'发现用券异常，需核对对应活动的规则生效日。':'未发现需要补查规则日期的线索。'}</p></li>
        ${v.trace.map((q,i)=>`<li><b>第 ${i+1} 次补查 · ${esc(q.group.label)}</b>
          <p>按优先值 ${fmt(q.value/q.price)} 选中「${esc(q.need)}」。M2 安排 ${esc(q.task.id)}，只读查询消耗 ${q.price} 个预算单位。</p>
          <p>M3 整理回执，来源为 ${esc(q.source.skuId)} 在 ${md(q.source.observedDate)} 的记录。规则生效日 ${md(q.date)}，起跌日 ${md(q.group.onset)}。</p>
          <p>返回 M4 重排，${q.before.score===q.after.score?'得分保持 '+q.after.score+' 分':q.before.score+' → '+q.after.score+' 分'}。M5 再核验，${status(q.before)}${status(q.before)===status(q.after)?'，日期已补齐但时间先后仍无法确定':' → '+status(q.after)}。</p></li>`).join('')}
        ${v.remaining.map(q=>`<li><b>未补查 · ${esc(q.group.label)}</b><p>${q.allowed?notRead+'，生效时间仍未核实。':esc(q.blocked)+'，未扣减预算。'}</p></li>`).join('')}
        <li><b>停止 · ${esc(v.stop)}</b><p>${v.ranked.some(c=>c.late)?'晚于起跌的变化列为后续影响，排除其对最初下跌的解释。':'只保留有来源的事实。时间吻合仍需业务复核。'}</p></li>
      </ol>
      ${v.ranked.length?`<h3>核验后排序</h3>${causeRows(r,v.ranked,true)}`:''}
      ${note('每轮只查一个有记录且预算允许的缺口。此次读取的是浏览器中的只读快照，公共工具层的服务端权限控制与真实查询留待联调。')}`;
  }

  function flow(s) {
    const r=s.report,i=s.step,m=modules[i];
    const sections=[()=>detection(r),()=>plan(s),()=>context(r),()=>ranking(r),()=>verify(r)];
    return heading('诊断过程',esc(s.question),`<a class="btn" href="#compare/M${i+1}">${icon('chart-column-big')}对比本模块</a>`)+steps(s)+
      `<section class="panel stage"><div class="panel-top"><div><h2>${icon(m.symbol,21)}${m.name}</h2><p>${m.question} <span class="divider">/</span> ${m.owner}</p></div>${control(s)}</div>
      ${sections[i]()}</section>
      <div class="stage-footer"><a class="btn" href="${i?'#flow/M'+i:'#overview'}">${icon('arrow-left')}${i?'上一步':'返回概览'}</a>
      <a class="btn primary" href="${i===4?'#overview':'#flow/M'+(i+2)}">${i===4?'查看诊断报告':'下一步 · '+modules[i+1].name}${icon('arrow-right')}</a></div>`;
  }
  function comparisons(r) {
    return [[r.items.filter(p=>p.fixed).length,r.flagged.length],
      [r.schedule.baseline,r.schedule.nodes.length],
      [r.context.fixed.length,r.context.kept.length],
      [0,r.review.initial.filter(c=>c.text.length).length],
      [r.review.candidates.length,r.review.remaining.length]];
  }
  const goals=[
    '建立同星期基线，联合异常幅度、持续性与活动共性触发诊断。用独立标注的异常事件比较误报、漏报和触发延迟。',
    '按输入输出动态构图，复用跨商品的查询。根据任务耗时、依赖与损失调整优先级。用相同资源和故障序列比较首批结论耗时、总耗时和重跑量。',
    '将重复证据合并，保留反证与引用，通过分级压缩动态分配 Token。固定模型、问题和 Token 上限，比较关键证据召回率、反证保留率及实际消耗。',
    '数值分析与大模型事件抽取并行。用历史标注拟合带正则的最小二乘权重，再按当前质量调整。用留出案例比较前一名命中率、前三名召回率和引用正确率。',
    '根据冲突、竞争解释、覆盖缺口与查询成本选择补查项。由权限、预算和证据状态控制停止，用同预算比较错误归因率、正确暂缓率和查询成本。'
  ];
  function schedulingComparison(s) {
    const a=s.report.schedule;
    if(!a.nodes.length) return blank('无待执行任务，无法比较调度顺序。');
    const summarize=(name,m)=>[name,'第 '+m.first+' 轮',m.average.toFixed(2)+' 轮',m.rounds.length+' 轮'];
    return `<div class="scheduler-study"><h3>单独比较调度顺序</h3>
      <p>固定 ${a.nodes.length} 个任务、${a.slots} 个执行位。两个策略都要等前置任务完成，每个任务占一轮。</p>
      ${rows(['策略','首款商品完成','按少卖件数加权的平均完成轮次','全部完成'],[
        summarize('就绪顺序 FIFO',a.fifo),summarize('损失优先',a)])}
      <p>${a.rounds.length===a.fifo.rounds.length?'两种策略的总轮次相同。':a.rounds.length>a.fifo.rounds.length?'本次损失优先多用 '+(a.rounds.length-a.fifo.rounds.length)+' 轮。':'本次损失优先减少 '+(a.fifo.rounds.length-a.rounds.length)+' 轮。'}加权平均反映高损失商品多久能先拿到结果，数值越小越早。调节执行位可重复比较。</p></div>`;
  }
  function compare(s) {
    const r=s.report,i=s.step,m=modules[i],values=comparisons(r),[before,after]=values[i];
    const bar=(v,name,cls)=>`<div class="bar-row"><span>${name}</span><div class="meter"><i class="${cls}" style="width:${100*v/Math.max(1,before,after)}%"></i></div><b>${fmt(v)} ${m.unit}</b></div>`;
    return heading('创新与对比','使用当前店铺、同一批商品和相同时间窗重算，结果仅描述本次输入。',
      `<a class="btn" href="#flow/M${i+1}">${icon('workflow')}查看诊断过程</a>`)+steps(s)+`
      <section class="panel stage"><div class="panel-top"><div><h2>${icon(m.symbol,21)}${m.name}</h2>
      <p>${m.owner} <span class="divider">/</span> ${interval(r.dates)} · ${r.items.length} 款商品</p></div>${control(s)}</div>
      <div class="comparison"><div><div class="approach"><b>常规做法</b><p>${m.basic}</p></div>
       <div class="approach"><b>本次改进</b><p>${m.method}</p></div></div>
       <div class="bars"><div class="panel-top"><h3>${m.measure}</h3>${chip('变化 '+signed(after-before)+' '+m.unit,after!==before?'blue':'')}</div>
       ${bar(before,'常规','base')+bar(after,'改进','new')}</div></div>
      ${i===1?schedulingComparison(s):''}${note(m.boundary)}
      <div class="goal"><h3>下一步验证</h3><p>${goals[i]}</p></div>
      </section>
      <section class="panel list"><div class="panel-top"><h2>五人分工与比较指标</h2>${chip(r.sample?'合成示例计算':'本地 CSV 计算','blue')}</div>
        ${rows(['模块','负责人','本页指标','常规','改进','差值','详解'],modules.map((item,j)=>[
          `<b>M${j+1}　${item.name}</b>`,item.owner,item.measure,fmt(values[j][0])+' '+item.unit,fmt(values[j][1])+' '+item.unit,
          signed(values[j][1]-values[j][0])+' '+item.unit,`<a href="#compare/M${j+1}" class="link">方法 ${icon('chevron-right',14)}</a>`]))}
        <p class="fine">工具调用是五个模块共用的只读能力。对比结果来自本次前端计算，未使用历史实验成绩。</p></section>`;
  }

  function sheet(title,body) {
    return `<div class="sheet-head"><h2 id="sheet-heading">${esc(title)}</h2><button aria-label="关闭" data-action="close">${icon('x',20)}</button></div><div class="sheet-body">${body}</div>`;
  }
  function dataSheet(s) {
    return sheet('店铺数据',`<p>当前使用 ${esc(s.data.shop)} 的 ${s.data.products.length} 款商品。最近一天为 ${s.data.end}。</p>
      <h3>导入店铺日报</h3><p>请选择 UTF-8 CSV，包含日期、成交件数、门店ID 和商品SKU。每款商品最近 14 天每天一行，缺报须补齐。支持最多 500 款、5 MB。</p>
      <div class="upload"><label for="file">${icon('file-spreadsheet',22)} 选择本地 CSV 文件</label>
      <input type="file" id="file" accept=".csv,text/csv"></div>
      <p class="error" role="alert" id="file-error" hidden></p>
      <div class="actions">${button('下载示例 CSV','template','','download')}${button('恢复合成示例','demo','','rotate-ccw')}</div>
      ${note('文件只在当前浏览器中计算，刷新即清除。客服记录仅用于本地溯源，导入文本不自动打分。无需登录、密钥或模型服务。')}`);
  }
  function groupSheet(r,g,initial=false) {
    const causes=(initial?r.review.initial:r.review.ranked).filter(c=>c.group===g);
    return sheet(g.label+' · '+g.items.length+' 款商品',
      `<p>${fmt(g.a.units)} → ${fmt(g.b.units)} 件，少卖 ${fmt(g.loss)} 件。${g.onset?'首次明显下跌在 '+md(g.onset)+'。':'未定位到起跌日。'}这些是商品销量差，不能直接算作某项原因造成的损失。</p>
      <h3>${initial?'补查前的线索':'线索与核验'}</h3>${causes.map(c=>`<div class="cause"><h4>${esc(c.title)} ${stateBadge(c)}</h4><p>${esc(c.reason)}。${c.date?'记录日期 '+md(c.date)+'。':'缺少可核验的发生日期。'}${c.late?'晚于起跌，无法解释首次下跌。':c.atBoundary?'窗口首日已下降，需补充更早的记录。':''}${advice[c.key]}</p>
        ${c.text.map(e=>`<blockquote>${esc(e.text.note)} ${more('product:'+r.items.findIndex(p=>p.id===e.id),esc(e.id)+' · '+md(e.text.date))}</blockquote>`).join('')}</div>`).join('')||blank('指标不足，暂缓归因。')}
      <h3>涉及商品</h3>${rows(['商品','少卖件数','触发方式','明细'],g.items.map(p=>[esc(p.name),fmt(p.loss),flag(p),more('product:'+r.items.indexOf(p),'核对')]))}`);
  }
  function productSheet(r,p){
    const notes=p.live.filter(d=>d.note);
    return sheet(p.name,`<p>${esc(p.id)} · ${esc(p.label)} · ${flag(p)}</p>
      ${stats([['对照期',fmt(p.base)],['本期',fmt(p.current)],['净变化',signed(-p.loss)]])}
      <h3>逐日销量与经营记录</h3>
      ${rows(['本期','销量','上周同日','销量','访客','订单','可售库存','价格','促销','用券失败 / 尝试'],p.live.map((d,i)=>[md(d.date),fmt(d.units),md(p.ref[i].date),fmt(p.ref[i].units),fmt(d.visits),fmt(d.orders),fmt(d.stock),fmt(d.price),d.promo==null?'—':d.promo?'是':'否',fmt(d.failed)+' / '+fmt(d.attempts)]))}
      <h3>原始记录</h3>${notes.map(d=>`<blockquote>${md(d.date)} · ${esc(d.note)}</blockquote>`).join('')||'<p>这款商品在本期没有文本记录。</p>'}
      ${note('“—” 表示没有数据。缺报和零值分开统计。两期逐日按星期对齐。')}`);
  }

  function reportText(s) {
    const r=s.report,v=r.review;
    const lines=['店铺销量诊断 | '+r.shop,r.sample?'合成示例 · 浏览器本地计算':'本地 CSV · 浏览器本地计算',
      '本期 '+r.dates[0]+' 至 '+r.dates.at(-1)+' / 对照 '+r.comparison[0]+' 至 '+r.comparison.at(-1),
      '',s.question,`销量 ${fmt(r.base)} → ${fmt(r.current)} 件，净变化 ${signed(-r.loss)} 件。${r.items.length} 款商品中有 ${r.flagged.length} 款触发核查。`,
      '', '一、商品分组与销量差'];
    for(const g of r.groups) {
      lines.push(`${g.label} · ${g.items.length} 款 · 少卖 ${fmt(g.loss)} 件 · 起跌 ${g.onset||'未定位'}`,takeaway(g,r),g.items.map(x=>x.id).join('、'));
    }
    lines.push(`其他商品合计 ${signed(r.offset)} 件。销量差不能直接归因于单一事件。`,
      '','二、候选原因与原始线索');
    for(const c of v.ranked) {
      lines.push(`${c.group.label} / ${c.title} · ${c.score} 分 · ${c.decision} · ${status(c)} · ${c.date||'日期待查'}`,
        c.reason+'。'+advice[c.key],...c.text.map(e=>e.id+' '+e.text.date+' '+e.text.note));
    }
    lines.push('','三、核验记录',...v.trace.map(q=>q.group.label+' · '+q.need+' · '+q.date+' · '+status(q.after)),
      ...v.remaining.map(q=>q.group.label+' · '+(q.allowed?(v.spent>=v.limit?'预算不足':'已停止补查'):q.blocked)),
      `补查 ${v.spent} / ${v.limit} 次。${v.stop}。`,
      '', '四、计算范围',`${r.schedule.nodes.length} 个任务，${r.schedule.slots} 个执行位。上下文使用 ${r.context.used} / ${r.context.budget} 字符。`,
      '本地规则演示，未调用模型。得分只用于排序，时间吻合不能单独证明因果关系。');
    return '\uFEFF'+lines.join('\r\n');
  }
  globalThis.StoreViews=Object.freeze({top,overview,table,flow,compare,dataSheet,productSheet,groupSheet,reportText});
})();
