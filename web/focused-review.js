import {renderTable} from './operator-review.js';

const approaches={general:'通用回答',strength:'按题意和强度排序',focused:'按原因与正反方向选择'};
const columns=['方法','可见原因全覆盖','正反证据同现','越题引用','无证仍引用'];
const number=x=>x.toLocaleString('zh-CN');
function node(tag,text,id){
  const n=document.createElement(tag);
  if(text)n.textContent=text;
  if(id)n.id=id;
  return n;
}
function choice(host,title,id,values,initial,unit){
  const label=node('label',title);
  const select=node('select',null,id);
  for(const value of values){
    const option=node('option',value+' '+unit);
    option.value=value;
    select.append(option);
  }
  select.value=initial;
  label.append(select);
  host.append(label);
  return select;
}

function exportCondition(digest,x){
  const csv=[['正文预算','引用上限','方法','总题数','有证据题数','可见原因全覆盖','双原因有证题数','两个原因均覆盖',
    '正反可用题数','正反证据同现','越题引用','无证题数','无证仍引用','上下文外引用','超出条数','重复引用','合成回归校验码']];
  for(const [method,name] of Object.entries(approaches)){
    const m=x[method];
    csv.push([x.budget,x.cap,name,x.n,x.eligible,m.allCovered,x.compareBoth,m.bothCovered,
      x.pairsAvailable,m.paired,m.unrelated,x.unanswerable,m.noEvidenceCitation,m.outsideBudget,m.overCap,m.duplicate,digest]);
  }
  const url=URL.createObjectURL(new Blob(['\ufeff'+csv.map(line=>line.join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
  const a=node('a');
  a.download='evidence-'+x.budget+'-'+x.cap+'.csv';
  a.href=url;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),5000);
}
function render(host,{digest,summary}){
  const intro=node('p','288 份合成报告，每份 14 个固定问题。每组 4,032 题，按同一份报告重复测量。' +
    '日常回答默认最多 4 条引用，明确要求简短时可以只看 2 条。');
  const controls=node('div',null,'focus-controls');
  const budget=choice(controls,'报告正文预算','focus-budget',[16,32,64,128,512],128,'Token');
  const cap=choice(controls,'回答引用上限','focus-cap',[2,4],2,'条');
  const save=node('button','下载当前对照 CSV','focus-csv');
  save.type='button';save.className='secondary-button';
  controls.append(save);
  const current=()=>summary.conditions.find(x=>x.budget===Number(budget.value)&&x.cap===Number(cap.value));
  const effect=node('p',null,'focus-effect');
  effect.setAttribute('role','status');
  const detail=node('div',null,'focus-detail');
  const note=node('p','合成回归仅核验引用范围。强度对照已知题目所指原因，按强度、质量和时间匹配度的乘积排序。'+
    '不同预算复用同一批问题，不能据此推算自然问法理解率或真实归因准确率。');
  function refresh(){
    const x=current();
    const {allCovered:c,paired:p}=x.pairedDelta;
    const wording=({wins,losses})=>wins&&losses?'增加 '+number(wins)+' 题，同时有 '+number(losses)+' 题退步':
      wins?'多 '+number(wins)+' 题':losses?'少 '+number(losses)+' 题':'打平';
    effect.textContent='与强度排序逐题比较，原因全覆盖'+wording(c)+'。'+
      (x.pairsAvailable?'同一原因的正反证据同现'+wording(p)+'。':'正反证据同现无适用题。')+
      (p.losses>p.wins?'只保留两条时优先覆盖两个原因，可能省略其中一条支持或反对记录。':'');
    const count=node('p','有可引用证据 '+number(x.eligible)+' 题，暂无可用证据 '+number(x.unanswerable)+' 题。'+
      '有 '+number(x.pairsAvailable)+' 题可同时查看同一原因的支持和反对记录。');
    const ratio=(n,d)=>d?number(n)+' / '+number(d):'无适用题';
    const rows=Object.entries(approaches).map(([method,name])=>{
      const m=x[method];
      return [name,(100*m.allCovered/x.eligible).toFixed(1)+'%',ratio(m.paired,x.pairsAvailable),
        ratio(m.unrelated,x.n),ratio(m.noEvidenceCitation,x.unanswerable)];
    });
    const table=renderTable({columns,rows,axis:1,max:100},'同一份报告和上限下的引用表现');
    const details=node('p','全覆盖指引用涵盖问题中所有有证据的原因，且没有引入无关记录。'+
      (x.compareBoth?'两个原因都可查的 '+number(x.compareBoth)+' 道对照题中，按强度排序覆盖两者 '+number(x.strength.bothCovered)+
        ' 题，按原因与方向选择覆盖两者 '+number(x.focused.bothCovered)+' 题。':'这一档没有两个原因都可查的对照题。'));
    detail.replaceChildren(count,table,details);
  }
  controls.addEventListener('change',refresh);
  save.addEventListener('click',()=>exportCondition(digest,current()));
  refresh();
  host.replaceChildren(intro,controls,effect,detail,note);
}

export async function mountFocus(host,request){
  if(host.dataset.ready||host.getAttribute('aria-busy')==='true')return;
  host.setAttribute('aria-busy','true');
  host.replaceChildren(node('p','正在核对引用实验…'));
  try{
    const data=await request('/api/evaluations/focused-questions',{},15000);
    if(data?.schema!=='focused-questions-1'||!data.synthetic||data.summary.cases!==288||data.summary.questions!==14||
      !/^[0-9a-f]{64}$/.test(data.digest)||data.summary.conditions.length!==10)throw Error('Unverified');
    for(const b of [16,32,64,128,512])for(const cap of [2,4]){
      const r=data.summary.conditions.find(x=>x.budget===b&&x.cap===cap);
      if(!r||r.n!==4032||!r.eligible||r.eligible+r.unanswerable!==r.n)throw Error('Missing evidence totals');
    }
    render(host,data);
    host.dataset.ready='true';
  }catch{
    host.replaceChildren(node('p','暂时无法核验问答实验，请收起后重新展开。经营诊断仍可使用。'));
  }finally{host.removeAttribute('aria-busy')}
}
