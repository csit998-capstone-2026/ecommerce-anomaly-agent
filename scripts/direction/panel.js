export function renderDirection(host,review){
  const make=(tag,content,cls)=>{
    const node=document.createElement(tag);
    if(content!==undefined)node.textContent=content;
    if(cls)node.className=cls;
    return node;
  };
  const fmt=n=>Number.isFinite(n)?n.toLocaleString('zh-CN',{maximumFractionDigits:2}):'—';
  const pct=x=>Number.isFinite(x)?(x*100).toFixed(2)+'%':'—';
  const delta=x=>!Number.isFinite(x)?'暂不可比':x===1?'持平':
    (x<1?'下降 ':'上升 ')+(Math.abs(1-x)*100<.05?'不足 0.1':(Math.abs(1-x)*100).toFixed(1))+'%';
  const metric={stock_on_hand:'可售库存',units_sold:'销量',visitors:'访客',paid_orders:'支付订单'};
  const missing=metric[review.metric]??'所需指标';
  const why={
    other:'这份报告没有把访客下降或支付转化下降列为首要核实方向。请先按原报告核对。',
    scope:'部分记录与报告的查询范围不一致。请回到工作台下载完整报告。',
    window:'两期需各有 1 至 8 个完整星期。请在工作台检查选择的起止日期。',
    unread:'这次没有查询'+missing+'。请先从可信的日报中核实，本页不追加查询。',
    quality:(review.date??'')+' 的'+missing+'记录缺失、过期或不一致。请先核对原始日报。',
    inventory:(review.date??'')+' 的库存与销量口径不合适。请先核实盘点时点及对照日是否有货。',
    visitors:(review.date??'')+' 的访客为零。请先核对到访记录和统计口径。',
    inconsistent:(review.date??'')+' 的订单、销量和访客数对不上。请先确认是否按相同口径统计。',
    coverage:'有货日期只覆盖 '+review.weekdays+' 个不同的星期几。需覆盖星期一至星期日，才可逐组复核。',
    'no-decline':'全期销量未减少，无需核对缺口。'
  };
  host.replaceChildren();
  host.classList.add('dr-detail');
  if(review.status!=='ready'){
    host.append(make('p',why[review.status]??'此报告暂不能复核。','dr-stop'));return;
  }
  const {full:f,days,orders,stable:s,votes}=review;
  const info=make('div',undefined,'dr-outcome');
  const issue=s.joint||s.late,known=orders==='ok';
  info.dataset.attention=String(issue||review.askOrders);
  const cause=review.direction==='traffic_decline'?'访客下降':'支付转化下降';
  const heading=s.joint&&s.late?'并行核对渠道、支付和到货记录':s.joint?'一起核对访客渠道和支付流程':
    s.late?'还需核对到货时间和库存记录':review.askOrders?'先补齐支付订单，再判断转化':
    f.restocked?'缺货后有复供，请分段核对':'未触发追加提醒';
  info.append(make('div','原报告优先核对'+cause,'dr-origin'),make('h3',heading));
  if(s.joint)info.append(make('p','在相同的有货日，访客'+delta(f.visitRatio)+'，支付率相对基准'+delta(f.rateRatio)+'。两项变化都值得复核，起点可能不同。'));
  if(s.late)info.append(make('p','期末有 '+f.zeros+' 天零库存、零销量。假设只补回有货日访客，预计多售 '+fmt(f.extra)+' 件，不足全期缺口的一半。'));
  if(f.restocked)info.append(make('p','库存归零后又有货。请比较缺货前、缺货中及复供后的销量，不能用连续缺货到期末的假设。'));
  if(review.askOrders)info.append(make('p','访客和每人次件数都在下降。每人次件数还受每单买几件影响。请核对支付订单，本页不会自动补查。'));
  if(!known&&!review.askOrders)info.append(make('p',orders==='incomplete'?'支付订单数据不全，请从 '+review.missingOrder+' 查起。': '本次未读取支付订单，无法判断转化变化。'));
  if(!issue&&!review.askOrders&&!f.restocked)info.append(make('p','现有记录未同时满足复核条件。可沿原方向继续调查，其他原因仍需结合经营记录判断。'));
  host.append(info);

  function stat(label,value,comparison){
    const node=make('div');node.append(make('span',label),make('strong',value),make('small',comparison));return node;
  }
  const stats=make('div',undefined,'dr-figures');
  stats.append(stat('全期少售',fmt(f.drop)+' 件',fmt(f.baseUnits)+' → '+fmt(f.units)+' 件'),
    stat('有货日访客',delta(f.visitRatio),fmt(f.baseVisits)+' → '+fmt(f.visits)+' 人次'),
    stat('有货日支付率',known?pct(f.orders/f.visits):orders==='unread'?'未查询':'不完整',
      known?'对照 '+pct(f.baseOrders/f.baseVisits)+' · '+fmt(f.baseOrders)+' → '+fmt(f.orders)+' 单':'未推测缺失值'));
  host.append(stats);
  const phase=make('section',undefined,'dr-series');
  const axis=make('div',undefined,'dr-axis');
  axis.append(make('h4','每日销量'),make('span','同星期基准','dr-legend dr-base'),
    make('span','实际','dr-legend dr-now'));
  if(f.zeros)axis.append(make('span','零库存','dr-legend dr-empty'));
  phase.append(axis);
  const view=make('div',undefined,'dr-plot');
  const max=Math.max(1,...days.flatMap(d=>[d.units,d.baseUnits]));
  const label=make('div',undefined,'dr-limits');
  label.append(make('span',fmt(max)+' 件'),make('span','0'));
  const bars=make('div',undefined,'dr-bars');
  for(const d of days){
    const cell=make('div',undefined,'dr-day');
    cell.toggleAttribute('data-out',d.zero);
    for(const [k,cls] of [['baseUnits','dr-base'],['units','dr-now']]){
      const bar=make('span',undefined,cls);
      bar.style.height=(100*d[k]/max)+'%';cell.append(bar);
    }
    bars.append(cell);
  }
  bars.setAttribute('aria-hidden','true');view.append(label,bars);phase.append(view);
  const control=make('input',undefined,'dr-scrub');
  control.type='range';control.min='0';control.max=String(days.length-1);
  control.setAttribute('aria-label','选择日期核对当日数据');
  const dateScale=make('div',undefined,'dr-scale');
  dateScale.append(make('span',days[0].date),make('span','选择一天'),make('span',days.at(-1).date));
  const today=make('output',undefined,'dr-current');
  function inspect(i){
    control.value=String(i);
    const d=days[i];
    Array.from(bars.children).forEach((node,n)=>node.toggleAttribute('data-selected',i===n));
    const message=d.date+'　实际 '+d.units+' 件，基准 '+fmt(d.baseUnits)+' 件。'+
      (d.zero?'零库存。':'有货。')+fmt(d.visits)+' 人次'+(known?'，'+d.orders+' 单。':'。');
    control.setAttribute('aria-valuetext',message);
    today.textContent=message;
  }
  control.oninput=()=>inspect(control.valueAsNumber);
  bars.onclick=event=>{
    const index=Array.from(bars.children).indexOf(event.target.closest('.dr-day'));
    if(index>=0){inspect(index);control.focus({preventScroll:true})}
  };
  inspect(0);
  phase.append(control,dateScale,today);host.append(phase);

  if(f.zeros&&!f.restocked&&review.direction==='traffic_decline'){
    const note=make('div',undefined,'dr-formula');
    note.append(make('h4','只补回有货日访客，能多卖多少？'),
      make('p',fmt(f.gap)+' 人次 × '+fmt(f.stockUnits)+' 件 ÷ '+fmt(f.visits)+' 人次 ≈ '+fmt(f.extra)+' 件。'),
      make('p','逐日相加缺少的访客。假设新增访客购买水平不变，零库存日无法接单。剩余缺口不能直接划给缺货。'));
    host.append(note);
  }
  const steps=make('details',undefined,'dr-steps');
  const labels=['星期一','星期二','星期三','星期四','星期五','星期六','星期日'];
  const flag=(joint,late)=>joint&&late?'两项':joint?'双降':late?'期末缺口':'未触发';
  const line=(list,values)=>{
    const li=make('li');
    li.append(...values.map(v=>make('span',v)));list.append(li);
  };
  const week=make('ol');
  for(const [i,name] of labels.entries()){
    const c=review.checks[(i+1)%7];
    line(week,['去掉'+name,'访客 '+delta(c.visitRatio),'支付率 '+delta(c.rateRatio),flag(c.joint,c.late)]);
  }
  steps.append(make('summary','去掉一个星期几，提醒还成立吗？'),
    make('p','每次去掉一个星期几的观察值和对应基准，共重算七次。全期满足条件且至少六次仍满足，才给出提醒。七次结果相互关联。'),
    make('p','双降 '+(known?votes.joint+' / 7':'无法核对')+'　·　期末缺口 '+(f.zeros&&!f.restocked&&review.direction==='traffic_decline'?votes.late+' / 7':'不适用')+'　·　全期 '+flag(f.joint,f.late),'dr-eval'),
    week,
    make('p','双降要求有货日访客与支付率相对基准都至少下降 15%，基准和实际分别至少 20 单、10 单。期末缺口用于访客方向，要求有货后连续零库存，估算增量大于零且不足缺口一半。两项都要求全期和有货日均少售。'));
  const detail=make('details',undefined,'dr-daily');
  const list=make('ol');
  for(const d of days)line(list,[d.date+' · '+(d.zero?'零库存':'有货'),
    '销量 '+fmt(d.baseUnits)+' → '+fmt(d.units),
    '访客 '+fmt(d.baseVisits)+' → '+fmt(d.visits),
    known?'支付单 '+fmt(d.baseOrders)+' → '+fmt(d.orders):'支付单未核实']);
  detail.append(make('summary','查看 '+days.length+' 天的基准和实际记录'),
    make('p','左侧是对照期相同星期几的平均数，右侧是当日实际值。全期比较全部日期。访客和支付率比较其中 '+f.stockDays+' 个有货日。'),list);
  host.append(steps,detail,make('p','这是探索性复核，只使用原报告已查数据。未改写结论，未执行经营操作。','dr-boundary'));
}
