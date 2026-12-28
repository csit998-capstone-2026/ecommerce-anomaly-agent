import {readFileSync} from 'node:fs';
import {hash} from 'node:crypto';
import {type Comparison, type prepareForm} from './protocol.ts';
import type {scoreStudy,paired} from './score.ts';
import {causeNames,decisionNames} from './schema.js';

const from=(file:string)=>readFileSync(new URL('../../'+file,import.meta.url),'utf8');
const asset=(file:string)=>from('docs/review-form/'+file);
const escape=(v:unknown)=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  .replaceAll('"','&quot;').replaceAll("'",'&#39;');
const declaration=(use:string)=>use==='practice'?'合成练习':'本地案例 · 来源自述';

export function renderReview(form:ReturnType<typeof prepareForm>){
  const parser=from('src/runtime/input-format.ts').split('const top=')[0]!;
  if(!parser.includes('export function parseUniqueJson')||parser.includes('export function fileIssue'))
    throw Error('输入解析模块版本已变化。');
  const js=[parser,from('scripts/reviews/schema.js'),asset('form.js')].map(v=>v.replace(/^export /gm,'')).join('\n');
  if(/<\/script/i.test(js))throw Error('复核模板内容错误。');
  const values:Record<string,string>={USE:declaration(form.use),ROLE:escape(form.role),ID:escape(form.batch.slice(0,10)),
    STYLE:asset('style.css'),HASH:hash('sha256',js,'base64'),JS:js,DATA:JSON.stringify(form).replaceAll('<','\\u003c')};
  return asset('template.html').replace(/@@([A-Z]+)@@/g,(_,k)=>values[k]!);
}
type Score=Awaited<ReturnType<typeof scoreStudy>>;
const table=(head:string[],rows:unknown[][])=>'<div class="scroll" role="region" aria-label="'+escape(head[0])+
  '" tabindex="0"><table><thead><tr>'+head.map(h=>'<th scope="col">'+escape(h)+'</th>').join('')+
  '</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map((x,i)=>i?'<td>'+escape(x)+'</td>':'<th scope="row">'+escape(x)+'</th>').join('')+
  '</tr>').join('')+'</tbody></table></div>';
const decimal=(n:number|null)=>n==null?'不可估计':n.toFixed(3);
const pretty=(choice:string,causes:string[])=>[decisionNames[choice as keyof typeof decisionNames],
  ...causes.map(v=>causeNames[v as keyof typeof causeNames])].join(' · ');
function metric(name:string,m:ReturnType<typeof paired>){
  const count=(v:number)=>m.denominator?v+' / '+m.denominator:'无符合案例';
  return [name,count(m.baseline),count(m.current),m.groupCount,decimal(m.equalGroupDelta),
    m.paired95?m.paired95.map(decimal).join(' 至 '):'不可估计'];
}
export function renderSummary(s:Score,a:Comparison['stats']){
  const n=a.n,disputed=n-a.agree;
  const grid=['指标','对照','当前','商品组','平均差','配对区间 95%'];
  const rows=s.cases.map(({id,label,prediction:p,adaptive:r})=>[id,pretty(label.choice,label.causes),
    pretty(p.fixed.choice,p.fixed.causes),pretty(p.adaptive.choice,p.adaptive.causes),
    r.correct?'一致':r.unsafe?'错误强判断':r.falseNormal?'错误判为正常':'需复核',r.reads]);
  const unfilled=Object.entries(s.coverage.remaining).filter(([,count])=>count>0).map(([k,v])=>
    (({...causeNames,...decisionNames} as Record<string,string>)[k]+'缺 '+v+' 例'));
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';form-action 'none';base-uri 'none'">
<title>复核结果 · ${escape(s.batch.slice(0,10))}</title><style>${asset('style.css')}</style></head>
<body><header><div class="brand">商流诊断 <span class="tag">${declaration(s.use)}</span></div>批次 ${escape(s.batch.slice(0,10))}</header>
<main><div class="intro"><h1>标注与算法复核</h1></div>
<p>人员独立性和来源均未核实。与参考判断一致不代表真实因果已证实。</p>
<section class="panel"><h2>两份原始标注一致 ${a.agree} / ${n}</h2>
<p>${disputed} 题有分歧，已由第三份记录裁决。完整判断的 Cohen κ 为 ${decimal(a.kappa)}。关键记录平均重合 ${decimal(a.keys.mean)}，后续核查指标平均重合 ${decimal(a.next.mean)}。两边都没有勾选的题目不计入重合度。</p>
<p>共 ${s.m5.correct.groupCount} 组商品。声明为合成 ${s.synthetic} 例，声明为真实 ${s.declaredReal} 例，未声明 ${s.undeclared} 例。</p>
<p>${unfilled.length?'距离六类各 5 例还有差距。'+unfilled.map(escape).join('、'):'六类均达到 5 例的数量目标。'}</p></section>
<section class="panel"><h2>M4 · 线索排序</h2><p>使用同一份完整数据，比较关闭和开启逐日时间核对。双项的分母为线索总数。</p>
${table(grid,[metric('单项首位命中',s.m4.singleTop1),metric('双项前两位覆盖',s.m4.doubleTop2)])}</section>
<section class="panel"><h2>M5 · 核验与补查</h2><p>相同可选范围、核验器和最多 6 次指标读取。比较固定顺序与自适应顺序。读取一行表示总次数除以案例数。</p>
${table(grid,[metric('判断完全一致',s.m5.correct),metric('错误强判断',s.m5.unsafe),metric('错误判为正常',s.m5.falseNormal),metric('每例读取',s.m5.reads)])}
<p>前两列汇总全部案例。差值先在同一商品内平均，再按商品等权计算当前减对照。比例差 0.100 表示增加 10 个百分点。读取差的单位为次。少于 2 个有效商品组不计算区间。</p></section>
<section class="panel"><h2>逐项核对</h2>
${table(['案例','参考判断','固定顺序','自适应顺序','当前结果','读取次数'],rows)}</section>
<footer>本地配对统计 · 2,000 次商品分组重采样 · 请保留原始标注与争议记录</footer></main></body></html>`;
}
