const psNum=n=>n.toLocaleString('zh-CN');
const psMean=(total,days)=>(Number(total)/days).toLocaleString('zh-CN',{maximumFractionDigits:2});
const psDay=date=>date.slice(5).replace('-','/');
const psEl=(tag,text='',cls='')=>{
  const node=document.createElement(tag);
  if(text!=='')node.textContent=text;
  if(cls)node.className=cls;
  return node;
};
const psId=(node,key)=>{node.id='post-'+key;return node};
const psAction=(key,text,action,cls='ps-button')=>{
  const node=psId(psEl('button',text,cls),key);
  node.type='button';node.onclick=action;return node;
};
const psVerdicts={
  steady:['两周都在筛查线以上','依次去掉一天和对应的对照日，两周的判断都没变。记录本次结果，按计划核对下一周的日报。'],
  fragile:['两周均过线，但判断受单日影响','下列日期会改变当周判断。请核实活动、大单或补录，并补看下一周。'],
  limited:['两周均过线，对照过于集中','去掉部分日期后对照期没有成交。换用成交分布更完整的整周再查。'],
  relapse:['首周过线，次周又回落','请核对第二周的库存、访客和活动记录。单看两周合计可能看不到回落。'],
  later:['第二周才回到线以上','请再观察一周，确认回升能否延续。'],
  below:['两周都仍在筛查线或以下','核对有无持续缺货或访客下降，再用最新日报重新诊断。'],
  waiting:['两周尚未查齐','请按下方日期补齐成交件数或等待结算。已查齐的整周单独展示。']
};
const psNote='只看所选两周，不预测后续销量，也不能证明措施有效。复查不会自动办结。';
const psDayState=x=>x.state==='later'?'待结算':x.state==='missing'?'缺报':psNum(x.value);
const psDaily=x=>'周'+'日一二三四五六'[x.dow];
const psOmit=(week,x)=>{
  if(week.crossed===null)return '未查齐';
  if(x.without===null)return '无对照';
  return (x.without?'过线':'未过')+(x.without!==week.crossed?' · 改变':'');
};
function psWeekNote(ref,week){
  const lines=[];
  if(week.missing.length)lines.push('缺报日 '+week.missing.join('、')+'。');
  if(week.unsettled.length)lines.push('待结算 '+week.unsettled.join('、')+'。');
  for(const d of week.flips){
    const x=week.days.find(row=>row.day===d);
    lines.push('去掉 '+d+' 的 '+psNum(x.value)+' 件及对照期对应的'+psDaily(x)+
      '，其余六天 '+psNum(week.total-x.value)+' 件，对照 '+psMean(ref.total-x.base,ref.weeks)+
      ' 件，改为'+(x.without?'过线':'未过线')+'。');
  }
  for(const day of week.unavailable)lines.push('去掉 '+day+' 的对应星期后，对照件数为零，无法核对。');
  if(week.crossed!==null&&!lines.length)lines.push('依次去掉一天和对应的对照日，7 次判断均未改变。');
  return lines;
}

// Align the two scales. The axis starts at zero. The table below always carries exact values.
function psBars(week,max){
  const svg=(tag,attrs)=>{
    const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for(const [name,value] of Object.entries(attrs))node.setAttribute(name,value);
    return node;
  };
  const chart=svg('svg',{viewBox:'0 0 336 108','aria-hidden':'true',class:'ps-bars'});
  chart.append(svg('line',{x1:4,x2:332,y1:80,y2:80,stroke:'#c9d4e0'}));
  const label=(v,x,y,cls)=>{
    const s=svg('text',{x,y,'text-anchor':'middle',class:cls});s.textContent=v;
    if(v.length>=5){s.setAttribute('textLength','42');s.setAttribute('lengthAdjust','spacingAndGlyphs')}
    chart.append(s);
  };
  week.days.forEach((d,i)=>{
    const h=58*Number(d.value??0n)/max,x=24+i*48;
    const flip=week.flips.includes(d.day);
    if(h)chart.append(svg('rect',{x:x-13,y:80-h,width:26,height:h,rx:3,fill:flip?'#b45309':'#3265ce'}));
    let amount=psDayState(d);
    if(amount.length>5)amount=Number(d.value).toLocaleString('zh-CN',{notation:'compact',maximumSignificantDigits:2});
    label(amount,x,72-h,flip?'ps-mark':'ps-value');
    label(psDay(d.day),x,100,'ps-label');
  });
  return chart;
}
function psWeek(ref,week,index,max){
  const card=psEl('section','','ps-week');
  const header=psEl('div','','ps-line'),crossed=week.crossed;
  const status=crossed===null?'未齐':crossed?'过线':'未过线';
  const changing=week.flips.length||week.unavailable.length;
  header.append(psEl('h4','第'+(index+1)+'周 · '+psDay(week.days[0].day)+' – '+psDay(week.days[6].day)),
    psEl('b',status,'ps-tag '+(crossed&&!changing?'ps-ok':'ps-watch')));
  const qty=psEl('p','','ps-total');
  if(crossed!==null){
    qty.append(psEl('strong',psNum(week.total)+' 件'),psEl('span',crossed?'日均 '+psMean(week.total,7)+' 件':
      '过线还差 '+psNum(week.needed)+' 件'));
  }else qty.append(psEl('strong','已核实 '+week.days.filter(x=>x.state==='ok').length+' / 7 天'));
  card.append(header,qty,psBars(week,max));
  for(const line of psWeekNote(ref,week))card.append(psEl('p',line,changing?'ps-warning':'ps-note'));
  return card;
}
function psEvidence(ref,review){
  const details=psId(psEl('details'),'details');
  details.append(psEl('summary','核对 14 天的成交与删日结果'));
  const text='对照取原对照期内相同星期几的均值。去掉某天时，两边都去掉这个星期几。其余六天合计超过对应对照的 90% 才过线。';
  details.append(psEl('p',text,'ps-note'));
  const table=psEl('table'),head=table.createTHead().insertRow();
  for(const title of ['复查日','对照均值','成交件数','去掉当天后'])head.append(psEl('th',title));
  const body=table.createTBody();
  for(const w of review.weeks)for(const x of w.days){
    const tr=body.insertRow(),day=psEl('th',psDay(x.day)+' '+psDaily(x));
    day.scope='row';
    tr.append(day,psEl('td',psMean(x.base,ref.weeks)),psEl('td',psDayState(x)),psEl('td',psOmit(w,x)));
    if(w.flips.includes(x.day))tr.className='ps-highlight';
  }
  details.append(table);
  return details;
}
function psLine(ref){
  const min=9n*ref.total/(10n*BigInt(ref.weeks))+1n;
  return '原对照周均 '+psMean(ref.total,ref.weeks)+' 件，单周至少 '+psNum(min)+
    ' 件才过线。下降正好 10% 仍在筛查范围内。';
}
function psSummary(ref,review,host){
  const [title,copy]=psVerdicts[review.status];
  const intro=psEl('div','','ps-line');
  const heading=psEl('h3',title);heading.tabIndex=-1;
  intro.append(heading,psAction('print','打印复查单',()=>window.print(),'ps-link'));
  const panels=psEl('div','','ps-columns');
  const max=Math.max(1,...review.weeks.flatMap(w=>w.days.map(x=>Number(x.value??0n))));
  review.weeks.forEach((w,i)=>panels.append(psWeek(ref,w,i,max)));
  const line=review.total===null?'':'两周合计 '+psNum(review.total)+' 件，日均 '+psMean(review.total,14)+' 件。';
  const legend=review.weeks.some(w=>w.flips.length)?'橙色柱对应会改变判断的日期。':'';
  host.dataset.status=review.status;
  host.replaceChildren(intro,psEl('p',copy),psEl('p',psLine(ref)+' '+legend,'ps-note'),panels,
    psEl('p',line+psNote,'ps-note'),psEvidence(ref,review));
  host.hidden=false;
  heading.focus({preventScroll:true});
  host.scrollIntoView({block:'nearest'});
}
function psPaper(ref,review,label,receipt){
  const paper=psId(psEl('article'),'paper');
  const [title,copy]=psVerdicts[review.status];
  const dates=w=>w.start+' 至 '+w.end;
  paper.append(psEl('h1','后续销量复查 · '+label),psEl('h2',ref.storeId+' / '+ref.skuId),
    psEl('p','对照期 '+dates(ref.baselineWindow)+'，日均 '+psMean(ref.total,ref.weeks*7)+' 件。观察期 '+
      dates(ref.anomalyWindow)+'，日均 '+psMean(ref.recent,ref.priorDays)+' 件。'),
    psEl('p',receipt+' 已确认结算至 '+review.settled+'。'),
    psEl('p','任务 '+ref.runId+' · 输入版本 '+ref.inputVersion.slice(0,16)),
    psEl('h2',title),psEl('p',copy+' '+psLine(ref)));
  review.weeks.forEach((w,i)=>{
    const note=w.crossed===null?'未查齐':psNum(w.total)+' 件，'+(w.crossed?'过线':'过线还差 '+psNum(w.needed)+' 件');
    paper.append(psEl('p','第'+(i+1)+'周 '+note+'。'+psWeekNote(ref,w).join('')));
  });
  if(review.total!==null)paper.append(psEl('p','两周合计 '+psNum(review.total)+' 件，日均 '+psMean(review.total,14)+' 件。'));
  const details=psEvidence(ref,review);
  paper.append(details.querySelector('table'),details.querySelector('p'),psEl('strong',psNote+' 文件来源未经认证。'));
  return paper;
}
