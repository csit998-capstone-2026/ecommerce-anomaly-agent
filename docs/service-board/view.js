(() => {
  'use strict';
  const {preview,batches}=/* SERVICE_DATA */;
  const $=id=>document.getElementById(id);
  const names={interrupted:'首次中断',repeat:'原计时复跑',guarded:'双时钟复跑',before:'修复前版本',current:'当前服务版本'};
  const labels={complete:'正常',cancel:'主动取消',error:'受控异常',inconsistent:'报告错配',timeout:'超时'};
  const info={
    ack:'并发发出 6 份同键请求，至全部收到受理回执的耗时。单位为 ms。',
    elapsed:'整轮执行含排队、预设故障、同步复算及下载核对，跨保护期时多一次任务。单位为 ms。',
    rss:'进程常驻内存快照，含客户端、服务与测量数据。单位为 MiB。',
    heap:'进程 JavaScript 堆使用量快照，包含保留的测量数据。单位为 MiB。'
  };
  const nf=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
  const fmt=x=>nf.format(x);
  const delta=x=>(x>0?'+':'')+fmt(x);
  const dur=ms=>[Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(x=>String(x).padStart(2,'0')).join(':');
  const time=s=>s.slice(0,19).replace('T',' ');
  const el=(tag,txt,style)=>{
    const node=document.createElement(tag);
    if(txt!=null)node.textContent=txt;
    if(style)node.className=style;
    return node;
  };
  function dataList(id,pairs){
    $(id).replaceChildren(...pairs.map(([name,value])=>{
      const pair=el('div');pair.append(el('dt',name),el('dd',value));return pair;
    }));
  }
  function paragraphs(id,...lines){
    $(id).replaceChildren(...lines.map(line=>el('p',line)));
  }
  const current=()=>batches.find(b=>b.trial===$('trial').value);
  function displayMetric(){
    const item=current(),metric=$('measure').querySelector('input:checked').value;
    const unit=['heap','rss'].includes(metric)?' MiB':' ms';
    $('measure-info').textContent=info[metric]+
      ' 从小到大排序，P95 取轮数乘以 95% 后向上取整的位置。少于 100 轮时，P99 就是最大值。表内读数四舍五入。';
    const list=Object.entries(labels).map(([key,name])=>[name,item.durations[key]]);
    list.push(['全部',item.overall]);
    const peak=Math.max(1,...list.map(([,v])=>v[metric]?.p95||0));
    const tbody=$('distribution').tBodies[0];
    tbody.replaceChildren(...list.map(([name,group])=>{
      const tr=el('tr'),head=el('th',name);head.scope='row';
      tr.append(head,el('td',fmt(group.n)));
      const sample=group[metric];
      if(!sample){
        const cell=el('td','未测','missing');cell.colSpan=4;tr.append(cell);
      }else for(const key of ['p50','p95','p99','max']){
        const cell=el('td',fmt(Math.round(sample[key])));
        if(key==='p50')cell.className='median';
        if(key==='p95'){
          cell.className='tail';
          cell.style.setProperty('--fill',Math.max(0,Math.min(100,sample[key]/peak*100))+'%');
        }
        tr.append(cell);
      }
      return tr;
    }));
    const pair=item.paired[metric];
    $('drift').textContent=pair.delta?
      '前后各取 '+fmt(pair.window)+' 轮，共有 '+pair.common+' 个相同输入与场景的组合。各组中位数的变化再取中位数为 '+delta(pair.delta.p50)+unit+
      '，范围为 '+delta(pair.delta.min)+' 至 '+delta(pair.delta.max)+unit+'。仅前段出现 '+pair.firstOnly+' 组，仅后段出现 '+pair.lastOnly+' 组。':
      '前后四分之一的共同组合不足，暂不比较变化。';
  }

  function show(){
    const x=current(),s=x.status,c=x.clocks;
    const problem=x.state==='failed'||x.state==='timing-failed'||x.longGaps||c?.longGaps||x.early.length;
    const state=x.trial==='interrupted'?'中断':problem?'未通过':x.qualified?'校验相符':'未结束';
    $('state').textContent=(preview?'预览 · ':'')+state+' · '+fmt(x.finished)+' / '+fmt(x.planned)+' 轮';
    $('state').className=!preview&&x.qualified?'pass':'caution';
    $('title').textContent=names[x.trial];
    $('times').replaceChildren(el('strong','观测跨度 '+dur(x.elapsedMs)),el('span',time(x.firstAt)+' 至 '+time(x.lastAt)+' UTC'));
    const tips=[];
    if(x.trial==='interrupted')tips.push('这次运行缺少结束记录，仅保留中断前的完整轮次。');
    else if(x.state==='failed')tips.push('本次运行出现意外失败，只核对了记录完整的轮次。');
    else if(x.state==='unfinished')tips.push('本页是生成时的进度快照，尚无完整验收结果。');
    if(x.early.length)tips.push('出现 '+x.early.length+' 次过短间隔。首次在第 '+x.early[0].wave+' 轮，实测 '+fmt(x.early[0].actualMs)+' ms，低于 29,990 ms 下限。');
    if(x.trailingBytes)tips.push('未计入末尾 '+fmt(x.trailingBytes)+' 字节。');
    if(x.longGaps||c?.longGaps)tips.push('存在超过 60 秒的长间隔，共 '+(c?.longGaps??x.longGaps)+' 次。');
    if(x.trial!=='current')tips.push('此批次属于旧版本，保留作历史复核。');
    $('warning').textContent=tips.join('');$('warning').hidden=!tips.length;
    const parts=[['已受理',s.accepted],['已完成',s.completed],['已取消',s.cancelled],['预设失败',s.failureModes]];
    $('balance').replaceChildren(...parts.map(([name,n],i)=>{
      const cell=el('div');cell.append(el('span',name),el('strong',fmt(n)));
      if(i)cell.prepend(el('b',i===1?'=':'+'));
      return cell;
    }));
    $('parts').replaceChildren(...parts.slice(1).map(([,n])=>{
      const bar=el('i');bar.style.flexGrow=String(n);return bar;
    }));
    $('explain').textContent='每轮都取消 1 个排队任务。预设失败包括执行异常 '+fmt(x.durations.error.n)+' 次、报告错配 '+fmt(x.durations.inconsistent.n)+' 次、超时 '+fmt(x.durations.timeout.n)+' 次。';
    dataList('reuse',[['并发请求',fmt(s.concurrentCopies)],['新任务',fmt(s.firstAccepted)],['直接复用',fmt(s.concurrentReplays)]]);
    dataList('safety',[['底层读取',fmt(x.reads.total)+' 次'],['终态再查',fmt(s.afterEndReplays)+' 次'],['过期后新受理',fmt(s.renewals)+' 次'],['轮末占用归零',fmt(s.idleChecks)+' 轮']]);
    const comparison=x.comparison;
    $('replay-note').hidden=!comparison;
    $('replay-note').textContent=comparison?
      '独立复算 '+comparison.reports+' 份固定输入，'+comparison.matching+' 份成功报告与当前服务一致，'+
      comparison.sameReads+' 份读取次数相同。核对同一实现的返回，不能判定真实经营原因。':'';
    $('coverage').textContent=x.combinations+' / 65 种组合';
    paragraphs('accounting',
      '共收到 '+fmt(s.http)+' 个 HTTP 响应。每轮健康检查与概览各 1 次，扣除后运行概览计入 '+fmt(s.counted)+' 次。',
      '预期 4xx 共 '+fmt(s.rejectedHttp)+' 次。每轮包括同键异参、过期版本、两个入口的容量拒绝、错版本提问和过期回执各一次。首任务未完成时还会拒绝读取报告。',
      '复用已有受理共 '+fmt(s.replayed)+' 次，其中并发重复 '+fmt(s.concurrentReplays)+' 次，终态再查 '+fmt(s.afterEndReplays)+' 次。超过保护期后新受理的任务单独计数。回执淘汰 '+fmt(s.evictions)+' 次。',
      '同步入口成功 '+fmt(s.directCompleted)+' 次，按设计拒绝 '+fmt(s.directRejected)+' 次。异步读取 '+fmt(x.reads.jobs)+' 次，同步读取 '+fmt(x.reads.direct)+' 次，与工具读取总量相符。');
    $('grid').tBodies[0].replaceChildren(...x.matrix.map((counts,i)=>{
      const tr=el('tr'),label=el('th',String(i+1).padStart(2,'0'));label.scope='row';
      tr.append(label,...counts.map(n=>el('td',n||'空缺',n?'':'missing')));return tr;
    }));
    paragraphs('protocol',
      '执行上限 1，保留 3 份任务。首任务执行上限 2,400 ms。实测异步运行峰值 '+s.peak+'，工具执行峰值 '+s.physicalPeak+'。连续两轮起点相隔目标 30 秒。系统时钟最长间隔 '+(x.finished>1?fmt(x.maxGap)+' ms':'未测')+'。',
      c?'系统和单调时钟共同控制开始时间。额外等待 '+fmt(c.rechecks)+' 次。单调时钟间隔范围为 '+(x.finished>1?fmt(c.minMonotonicGapMs)+' 至 '+fmt(c.maxMonotonicGapMs)+' ms':'未测')+'。':'原方案仅记录系统时钟的轮次起止，单调间隔与额外等待均未测。',
      '保护期为 10 分钟。'+(x.probes?'到期后重新受理的探针间隔为 '+fmt(x.probes.minAge)+' 至 '+fmt(x.probes.maxAge)+' ms。':'尚无到期后受理记录。'),
      '内存快照包含同进程的 HTTP 客户端和测量记录。运行负载与版本可能不同，不能跨批次推断性能改善或内存泄漏。',
      '测量程序及输入 SHA-256　'+x.version,
      '原始记录 SHA-256　'+x.checksum);
    displayMetric();
  }
  for(const x of [...batches].reverse()){
    const option=el('option',names[x.trial]);option.value=x.trial;$('trial').append(option);
  }
  $('trial').addEventListener('change',show);
  $('measure').addEventListener('change',displayMetric);
  show();
})();
