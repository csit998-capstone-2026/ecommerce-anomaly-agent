function loadLedgerEvidence(study,digests){
  const by=id=>document.getElementById(id);
  function create(tag,text,kind){
    const el=document.createElement(tag);
    if(text!==undefined)el.textContent=text;
    if(kind)el.className=kind;
    return el;
  }
  const p=(s,k)=>create('p',s,k);
  const fmt=x=>x.toLocaleString('en-US');
  const meters=items=>{
    const group=create('div',null,'metrics');
    for(const [label,value,info] of items){
      const entry=create('div');
      entry.append(create('span',label),create('strong',value),create('small',info));
      group.append(entry);
    }
    return group;
  };
  function list(items){
    const dl=create('dl');
    for(const [label,value] of items)dl.append(create('dt',label),create('dd',value));
    return dl;
  }
  function duration(ms){
    if(ms<60000)return (ms/1000).toFixed(2)+' 秒';
    const h=Math.floor(ms/3600000),m=Math.floor(ms%3600000/60000);
    return (h?h+' 小时 ':'')+m+' 分 '+Math.floor(ms%60000/1000)+' 秒';
  }
  const svg=(tag,props)=>{
    const el=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for(const [k,v] of Object.entries(props))el.setAttribute(k,v);
    return el;
  };
  const mode=by('run-mode'),slider=by('round-number');
  if(study.long)mode.append(new Option('长间隔登记','long'));
  else by('batch-label').hidden=true;
  let focusBar;
  function update(){
    const batch=study[mode.value],{stats,summary:s,rows,footer:f}=batch,t=s.totals;
    by('summary').replaceChildren(
      meters([['留存事项',fmt(t.items)+' 项','其中 '+t.closed+' 项办结'],
        ['处理记录',fmt(t.events)+' 条',fmt(t.tasks)+' 个诊断任务'],
        ['版本冲突',fmt(rows.length)+' 次','重启进程 '+t.reopens+' 次']]),
      p('A 端写入 '+t.winnerA+' 次，B 端写入 '+t.winnerB+' 次。若按角色分，报告生成方成功更新 '+stats.primary+' / 500 次。','highlight'),
      p((s.status==='complete'?'通过本批约定检查':'计时条件未通过')+'　·　总用时 '+duration(s.elapsed)+'　·　每 25 轮轮换重启一端。','note'));
    const maximum=Math.ceil(Math.max(...rows.map(r=>r.ms))/100)*100;
    by('limit').textContent='纵轴上限 '+fmt(maximum)+' ms · 橙色含重启';
    const graph=svg('svg',{viewBox:'0 0 1000 100',preserveAspectRatio:'none'});
    for(const row of rows){
      const h=Math.max(1,Math.round(100*row.ms/maximum));
      graph.append(svg('rect',{x:(row.n-1)*2,y:100-h,width:row.reopens?3:2,height:h,fill:row.reopens?'#ad4b0c':'#4780bb'}));
    }
    focusBar=svg('line',{y1:0,y2:100,stroke:'#112f52','stroke-width':4});
    graph.append(focusBar);by('bars').replaceChildren(graph);
    by('capacity-end').replaceChildren(create('strong','满额后还能办结原来的事项'),
      p('第 501 项登记返回 '+f.statuses[0]+'，查不到成功回执（'+f.statuses[1]+'）。第一项办结成功（'+f.statuses[2]+'）。两个进程都重启后，逐项复核 '+f.verified+' 项，合计 '+fmt(f.events)+' 条处理记录。'));
    const time=(name,r)=>[name+'（'+r.n+' 轮）','中位 '+r.p50+' ms，第 95 百分位 '+r.p95+' ms'];
    by('timing').replaceChildren(list([time('常规',stats.regular),time('含重启',stats.restart),
      ['最后全量复核',duration(f.ms)],['两次开始的间隔',fmt(s.minGap)+' 至 '+fmt(s.maxGap)+' ms'],
      ['HTTP 请求',fmt(t.requests)+' 次'],['物理读取',fmt(t.reads)+' 次'],['暂忙',t.busy+' 次'],
      ['历史核对',fmt(t.historyChecks)+' 次'],['回执与重放核对',fmt(t.recoveries)+' 次']]));
    show();
  }
  function show(){
    const n=Number(slider.value),r=study[mode.value].rows[n-1];
    const status=r.revision===4?'核实中':'已办结';
    const side=j=>j?'B':'A';
    const primary=side((n-1)%2),winner=side(r.winner);
    const label='第 '+n+' 轮 · '+status+' · '+r.ms+' ms'+(r.reopens?' · 含进程重启':'');
    slider.setAttribute('aria-valuetext',label);
    for(const k of ['x1','x2'])focusBar.setAttribute(k,String(n*2-1));
    by('step').replaceChildren(create('h3',label),
      list([['登记与补查',primary+' 端先登记，关联两次补查后到第 3 版。重复确认只取回原回执。'],
          ['同时更新',winner+' 端写入第 4 版（201）。'+side(1-r.winner)+' 端遇到版本冲突（412），没有写入回执。'],
          ['本轮结束',r.n+' 个事项，共 '+fmt(r.events)+' 条记录，已办结 '+r.closed+' 项。'],
          ['实际调用',r.requests+' 次请求，'+r.reads+' 次读取，'+r.busy+' 次暂忙。']]));
    by('milestone').textContent=n===500?'首次重启':'下一次重启';
  }
  function jump(n){slider.value=String(n);show()}
  slider.oninput=show;
  by('first-step').onclick=()=>jump(1);
  by('last-step').onclick=()=>jump(500);
  by('milestone').onclick=()=>jump(slider.value==='500'?25:25*(1+Math.floor(slider.value/25)));
  mode.onchange=update;update();

const connection=by('connection'),serverPair=by('server-pair'),trial=by('trial');
  const r=study.contention;
  function race(){
    const method=connection.value,group=serverPair.value;
    const active={initial:r,repeat:study.repeat,reconnected:study.connection.first.contention,recorded:study.connection.crossed}[trial.value];
    const s=(group==='all'?active.byMethod:active.byPair[Number(group)])[method];
    const panel=by('role-result');
    const block=create('div',null,'scores');
    for(const [k,label] of [['a','A 端'],['maker','生成报告方'],['receipt','最后重放方'],['first','客户端先发方']]){
      const value=create('strong',s[k]+' / '+s.n);
      value.dataset.role=k;
      const meter=create('progress');
      meter.max=s.n;meter.value=s[k];meter.setAttribute('aria-label',label+'成功写入次数');
      block.append(create('span',label),meter,value);
    }
    const changes=s.changed.toA+s.changed.toB;
    panel.replaceChildren(create('h3','成功写入的一方'),block,
      p('只交换最后重放回执的端点，成功方改变的配对为 '+changes+' / '+s.n/2+
        '。其中 '+s.changed.toA+' 对从 B 换到 A，'+s.changed.toB+' 对从 A 换到 B。'),
      p(group==='all'?'每个端点分别扮演每个角色 '+s.n/2+' 次。':'此处仅看同一对进程的 '+s.n+' 次更新。','note'));
    const m=active.byMethod.now;
    by('outcome').replaceChildren(create('strong',({initial:'原版首轮 · 可逐条核对',repeat:'原版复跑 · 另起进程，只留汇总',reconnected:'新版首轮 · 只留汇总',recorded:'新版第二轮 · 可逐条核对'})[trial.value]),
      p('四种方式共 '+active.n+' 次并发更新，均只写入一版。立即发送时的 '+m.n+
        ' 次中，生成报告方写入 '+m.maker+' 次，最后重放方写入 '+m.receipt+' 次。'+
        (active.decision.bound?'最后重放角色达到预设门槛。':'未达到预设的最后重放角色影响门槛。')+
        '无法据此判断具体的连接池或磁盘机制。'));
    const t=active.totals;
    by('race-cost').textContent='按轮统计 '+fmt(t.attempts)+' 次 HTTP 请求、'+fmt(t.tasks)+' 个诊断任务、'+fmt(t.reads)+
      ' 次实际读取、'+fmt(t.checks)+' 次历史核对。包括预热额外读取，未计入每组末尾的汇总检查。';
  }
  if(study.repeat)trial.append(new Option('原版复跑 · 仅汇总','repeat'));
  trial.append(new Option('新版首轮 · 仅汇总','reconnected'),new Option('新版第二轮 · 逐次记录','recorded'));
  trial.onchange=serverPair.onchange=connection.onchange=race;race();

  const day=study.day;
  if(day){
    by('calendar').hidden=false;by('clock-link').hidden=false;
    const phase=by('clock-phase'),names=['上海 · 在线','上海 · 断网后恢复','UTC · 在线'];
    const d=day.summary,target=Date.parse(d.target);
    function change(){
      const step=day.samples.find(sample=>sample.stage===phase.value);
      const panel=by('clock-view');panel.replaceChildren();
      step.views.forEach((v,j)=>{
        const [open,late,today,closed]=v.counts;
        const item=create('article');
        item.append(create('h3',names[j]),p(v.day+' · '+((v.at-target)/1000).toFixed(1)+' 秒','note'),
          list([['今天可见',v.only===1?'甲':v.only===2?'乙':'请核对'],
            ['未办结',open+' 项'],['逾期',late+' 项'],['今天',today+' 项'],['已办结',closed+' 项'],
            ['提醒',v.connection?'读取异常':'无异常提示']]),
          p(v.editor&&v.filter&&v.focus&&v.visible?'甲的草稿、焦点与筛选均保留。':'有一项未保留，请核对。','foot'));
        panel.append(item);
      });
    }
    const lag=t=>t===null?'未观察到':t+' ms';
    const labels={complete:'通过换日与计时检查','timing-failed':'计时条件未通过','functional-failed':'功能检查未通过'};
    by('day-status').replaceChildren(create('strong',labels[d.status]+' · '+duration(d.elapsed)),
      p('上海两个页面相对零点的首次日期变化分别为 '+lag(d.lagMs[0])+'、'+lag(d.lagMs[1])+
        '。UTC 对照页'+(d.lagMs[2]==null?'没有换日。':'日期发生变化。')+
        (day.unchanged?'服务端三项记录保持不变。':'台账内容有变动。')));
    const view=by('day-counts');
    view.append(p('观察零点为 '+d.target+'。每张卡片的秒数表示取样时刻相对该边界的时间。'));
    for(const [i,q] of d.requests.entries())view.append(p(names[i]+' · 统计 '+q.stats+'，清单 '+q.lists+'，失败 '+q.failures+
      '，写入 '+q.writes+'，脚本或异常响应 '+q.errors+'，外部请求 '+q.other+'。'));
    if(d.issues.length||d.timing.length)view.append(p([...d.issues,...d.timing].join(' / ')));
    phase.onchange=change;change();
  }
  const {summary:copies,rows:observations}=study.copies;
  const write=by('copy-action'),sequence=by('copy-sequence'),round=by('copy-round');
  by('copy-measures').replaceChildren(meters([
    ['完整恢复',copies.n+' / '+copies.n+' 份','核对全部历史和版本绑定'],
    ['含本次新版本',copies.included+' 份','其他 '+(copies.n-copies.included)+' 份保留提交前状态'],
    ['受控中间提交',copies.mid+' 轮','已收到进度，仍有页面未复制']
  ]));
  function stepCopy(){
    const r=observations.find(v=>v.n===Number(round.value));
    const rev=x=>x?'第 '+x+' 版':'尚未登记';
    const times={call:'调用备份',begin:'开始取页',part:'首次回调',copied:'复制结束',done:'清单完成',send:'发起写入',ack:'写入确认'};
    const schedule=Object.entries(times).sort(([a],[b])=>r.when[a]-r.when[b])
      .map(([k,name])=>[name,fmt(r.when[k])+' 微秒'+(k==='part'?' · 还剩 '+r.remaining+' 页':'')]);
    const card=create('article');
    card.append(create('h3','第 '+r.n+' 轮 · 相对时刻'),list(schedule));
    by('copy-step').replaceChildren(meters([
      ['保存前',rev(r.before),'同一事项'],
      ['成功提交后',rev(r.after),r.action==='attach'?'两版共用一份回执':'增加一版记录'],
      ['恢复可见',rev(r.depth),'本份台账共 '+fmt(r.counts.events)+' 条记录']
    ]),card,p('本轮逐项核对 '+fmt(r.reviewed.history)+' 份历史、'+fmt(r.reviewed.receipts)+' 份回执和 '+
      fmt(r.reviewed.versions)+' 个版本绑定，包含应查不到的记录。时间从本轮选定动作前开始。','note'));
  }
  function filterCopies(){
    const view=observations.filter(r=>r.action===write.value&&r.order===sequence.value);
    const after=view.filter(r=>r.depth===r.after).length;
    const legend={prior:'操作成功后才开始复制。',later:'备份完成后才发出变更。',
      part:'首次回调时暂停，通过另一进程写入并确认。',concurrent:'开始复制时并行请求保存，返回先后可能变化。'};
    by('copy-brief').textContent='新版本 '+after+' / '+view.length+'，旧状态 '+(view.length-after)+' / '+view.length+'。'+legend[sequence.value];
    round.replaceChildren(...view.map(r=>new Option('第 '+r.n+' 轮'+(r.depth===r.after?' · 新版本':' · 旧状态'),r.n)));
    stepCopy();
  }
  sequence.onchange=write.onchange=filterCopies;round.onchange=stepCopy;filterCopies();
  by('copy-foot').textContent='首轮累计核对 '+fmt(copies.historyChecks)+' 份历史、'+fmt(copies.receiptChecks)+
    ' 个回执位置、'+fmt(copies.bindingChecks)+' 个版本绑定。最后保留 '+copies.end.items+' 项、'+copies.end.events+' 条处理记录。';
  const evidence=study.connection,inspection=evidence.trial;
  const fieldNames=['诊断报告','台账统计','事项清单','完整历史','原始回执'];
  const states={ok:'一致',changed:'拒用副本',busy:'暂忙',offline:'暂不可用',network:'请求未到达',
    status:'状态异常',different:'内容不符'};
  const stage=by('media-stage');
  function compareMedia(){
    const n=Number(stage.querySelector(':checked').value),entries=inspection.stages[n];
    for(const [i,b] of entries.entries()){
      const view=by(i?'media-new':'media-prior');
      view.replaceChildren(create('h3',i?'新版 · 核对原文件':'原版 · 保留连接'),
        list(fieldNames.map((name,k)=>[name,states[b.checks[k]]])));
      for(const [k,dd] of view.querySelectorAll('dd').entries())if(b.checks[k]!=='ok')dd.className='attention';
    }
    const warn=n===1||n===2;
    const advice=[
      '两版都能核对同一条登记的全部信息。每个进程只读取自己的临时库。',
      '原路径已经缺少台账。原版仍通过旧连接返回记录，新版暂停台账读取。可以先下载诊断报告。',
      '原路径换成了内容相同的副本。原版还能显示登记，但无法从返回内容确认文件身份。新版暂停读取，请先找回原目录。',
      '原文件回到原位，两版都能重新读到原登记。新版重新连接后，原报告仍在。若之前提交时断开，先核对原回执。'
    ];
    by('media-decision').className=warn?'highlight':'outcome';
    by('media-decision').textContent=advice[n];
  }
  stage.onchange=compareMedia;compareMedia();
  by('media-end').textContent='结束时分别只读打开原库，两条登记均与初始记录相同。新版实际重连 '+
    inspection.byServer[1].session.reopened+' 次。此试验不含突然断电或设备损坏。';
  for(const [i,sample] of evidence.capacity.entries()){
    const before=i<3;
    const label=(before?'重连首版':'日志复查版')+'第 '+(before?i+1:i-2)+' 次';
    const info=sample.status==='failed'?'第 '+(sample.rows+1)+' 项中断，未做全量终检':
      '终检通过，'+fmt(sample.totals.events)+' 条记录，暂忙重试 '+sample.totals.busy+' 次';
    by('media-attempts').querySelector('ol').append(create('li',label+' · '+sample.rows+' / 500 · '+info));
  }
  for(const [i,r] of [evidence.first.contention,evidence.crossed].entries()){
    const backup=i?evidence.copies:evidence.first.copy.result;
    by('media-repeats').append(create('h3',i?'第二轮 · 留存明细':'第一轮 · 仅存汇总'),
      list([['仅一人写入',r.n+' / '+r.n],['重放方写入',r.byMethod.now.receipt+' / 120（立即发送）'],
        ['完整恢复',backup.n+' / '+backup.n+' 份'],['并行时含新版',backup.orders.concurrent.after+' / 16 份']]));
  }
  by('media-repeats').append(p('两次复查均未达到原先的重放方影响门槛。胜者次序仍可能受连接方式和运行环境影响。'));
  const mediaKeys={first:'重连初测',second:'重连复测',third:'重连第三次',fixed:'日志复查版首轮',repeat:'日志复查版第二轮',
    trial:'目录移动对照',summaries:'新版复跑汇总',copies:'新版副本明细',crossed:'新版并发明细',watch:'双盘连续观察'};
  const labels={copies:'备份恢复',capacity:'连续登记',long:'长间隔登记',contention:'并发更新首轮',repeat:'并发复跑摘要',day:'换日观察'};
  for(const [key,digest] of Object.entries(digests))by('signatures').append(p(labels[key]),create('code',digest));
  for(const [key,digest] of Object.entries(evidence.files))by('signatures').append(p(mediaKeys[key]),create('code',digest));
}
