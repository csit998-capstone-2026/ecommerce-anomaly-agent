import {mkdir,writeFile} from 'node:fs/promises';
import {once} from 'node:events';
import {dirname,resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {createAppServer} from '../src/server.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {extendedReview} from '../src/experiments/review.ts';

type Frame={title:string;text:string;image:string};
export function renderWalkthrough(frames:Frame[]){
  if(!frames.length) throw Error('No offline frames');
  const data=JSON.stringify(frames).replaceAll('<','\\u003c');
  return `<!doctype html><html lang="zh-CN">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>电商经营异常诊断系统 · 离线演示</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f6fb;color:#142b4e;font:16px/1.5 system-ui,"PingFang SC","Microsoft YaHei",sans-serif}
main{width:min(100%,1460px);min-height:100svh;margin:auto;display:flex;flex-direction:column;padding:14px 28px;gap:9px}
nav,header{display:flex;align-items:center;justify-content:space-between;gap:14px}
header small{font-size:14px;color:#4d617c}header strong{color:#1d48a8;font-weight:700}
h1{margin:0;font-size:clamp(20px,2vw,30px);letter-spacing:.01em}p{margin:2px 0;color:#415676;font-size:clamp(15px,1.18vw,19px);line-height:1.6}
figure{margin:0;background:white;border:1px solid #d5dfef;border-radius:12px;display:grid;place-items:center;padding:6px;flex:1;min-width:0}
img{display:block;max-width:100%;width:100%;height:calc(100svh - 209px);min-height:260px;object-fit:contain;cursor:zoom-in}
nav{justify-content:center;flex-wrap:wrap}select,button{min-height:42px;padding:6px 14px;background:white;font:inherit;border:1px solid #c6d3e9;color:#1c3e77;border-radius:8px;cursor:pointer}button:last-child{background:#194ab2;color:white;border-color:#194ab2}button:disabled{opacity:.45;cursor:default}
figure:fullscreen{padding:6px}figure:fullscreen img{height:96vh;cursor:zoom-out}#counter{font-variant-numeric:tabular-nums;color:#2c518a}
@media(max-width:700px){main{padding:12px}header{flex-wrap:wrap;gap:2px}nav{gap:6px}select{order:-1;width:100%}img{height:auto;min-height:0}figure{min-height:180px;flex:0}}
</style>
<main>
<header><strong>电商经营异常诊断系统</strong><small>离线演示 · 软件实测截图 · ← → 切换 · 点击图片放大</small></header>
<section aria-live="polite"><h1></h1><p id="note"></p></section>
<figure><img alt="" tabindex="0" role="button" aria-label="放大或缩小当前截图"></figure>
<nav aria-label="演示导航"><button id="previous">上一页</button><select aria-label="选择画面"></select><span id="counter"></span><button id="next">下一页</button></nav>
</main>
<script>
const frames=${data};
const get=q=>document.querySelector(q);
const menu=get('select');const pic=get('img');
let current=0;
frames.forEach((f,i)=>menu.add(new Option(String(i+1).padStart(2,'0')+'  '+f.title,String(i))));
function show(n){
 current=Math.max(0,Math.min(n,frames.length-1));
 const frame=frames[current];menu.value=String(current);
 get('h1').textContent=frame.title;get('#note').textContent=frame.text;
 get('#counter').textContent=(current+1)+' / '+frames.length;
 pic.src=frame.image;pic.alt=frame.title+'。'+frame.text;
 get('#previous').disabled=current===0;get('#next').disabled=current===frames.length-1;
}
menu.onchange=()=>show(Number(menu.value));
get('#next').onclick=()=>show(current+1);
get('#previous').onclick=()=>show(current-1);
pic.onclick=()=>document.fullscreenElement?document.exitFullscreen():get('figure').requestFullscreen?.();
document.addEventListener('keydown',e=>{
 if(e.target===menu)return;
 if(e.key==='ArrowLeft')show(current-1);
 if(e.key==='ArrowRight')show(current+1);
 if(e.key==='Enter'&&e.target===pic)pic.click();
});
show(0);
</script></html>`;
}

async function capture(){
  if(!(await extendedReview()).sourceCurrent) throw Error('Run npm run eval:extended first');
  const server=createAppServer({contextTokenCounter:await localTokenizer()});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address=server.address();
  if(!address||typeof address==='string')throw Error('Missing local port');
  const base='http://127.0.0.1:'+address.port;
  const browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width:1420,height:930},reducedMotion:'reduce'});
  page.setDefaultTimeout(9000);
  const frames:Frame[]=[];
  const snap=async(title:string,text:string,selector?:string)=>{
    const image=selector ? await page.locator(selector).first().screenshot({animations:'disabled'})
      : await page.screenshot({animations:'disabled'});
    frames.push({title,text,image:'data:image/png;base64,'+image.toString('base64')});
  };
  const diagnose=async(id:string)=>{
    await page.click('[data-view="workbench"]');
    await page.selectOption('#demo-sample',id);
    await page.click('#demo-run');
    await page.locator('#demo-feedback').filter({hasText:'示例诊断完成'}).waitFor();
  };
  try{
    await page.goto(base+'/#workbench');
    await page.locator('#api-status:not(.loading)').waitFor();
    await snap('从一件商品开始排查','可导入日报，也可以选择一份样例。本组离线截图来自同一台本地服务，点击切换查看当时的输出。');
    await diagnose('02');
    await snap('销量先跌，随后才断货','合成样例 02。日均销量下降 91.4%，访客下降约 69.7%。差距超过 15 个百分点，系统追加库存查询。','#result-overview');
    await snap('初跌和后续影响分开排序','5 月 28 日销量已跌至 59 件，库存还有 96 件。6 月 1 日库存与销量才一同归零。两条趋势线独立缩放，分数仅用于排序。','#diagnosis .analysis-grid');
    await page.click('#result-ask');
    await page.click('[data-question="主要证据有哪些？"]');
    await page.click('[data-question="有没有反对证据？"]');
    await page.locator('.assistant-references').last().filter({hasText:'ev-stockout-2'}).waitFor();
    await snap('追问一条反对证据','本地结构化报告问答把证据编号连回本次运行。缺货记录出现得晚，限制了用它解释初跌的说法。','#assistant-messages');
    await diagnose('04');
    await snap('访客与库存查询失败','合成样例 04。有销量记录，却缺少可用的访客和库存数据。确认销量下降后，系统仍然保留对原因的判断。','#result-overview');
    await diagnose('basket');
    await snap('订单没有减少，为什么少卖了','合成反例。按 8 个可比日汇总，两期各 97 单，每单件数从 3 件降至 1 件。即使转化率下降，也需要先检查件单量。','#result-overview');
    await diagnose('uci');
    await snap('用公开交易检查判断边界','UCI Online Retail，Chen, D. (2015)，按日汇总，CC BY 4.0。只有成交件数，缺少根因标签。此例展示对缺日和证据不足的处理。','#result-overview');
    await page.click('[data-view="experiments"]');
    await page.locator('[data-mock-module="1"]').waitFor();
    if(await page.locator('#mock-comparison .mock-warning').count())throw Error('Refresh main comparison before capture');
    await snap('五个模块各自对照','主表有 324 个合成评测输入。M4 与 M5 共用 72 个经营案例。比较发生在同一行内，不能把不同模块的指标相加。','#mock-comparison');
    const descriptions=[
      ['局部重跑','访客读取发生暂时错误时，只重跑失败节点和受影响的下游。整轮重启读取 5 次，局部修复读取 4 次。'],
      ['正文预算','同一组证据，预算设为 32 Token。启发式估算可能装入过多材料。此处用本地分词器核对每个片段的实际长度。'],
      ['调用前检查','同一项库存查询，来源可用时放行。高风险情况下只返回请求审批的决策，读取次数为零。'],
      ['时序与排序','相同记录分别关闭和启用时序约束。缺货出现在销量初跌之后，不能独自解释下跌的开端。'],
      ['核验后继续补查','这个合成回归例中，发现缺货晚于初跌后，系统多查一次促销，找到更早的活动变化。'],
    ];
    for(const [i,[name,text]] of descriptions.entries()){
      await page.click('[data-mock-module="'+(i+1)+'"]');
      if(i===1)await page.selectOption('#replay-parameter','32');
      if(i===2)await page.selectOption('#replay-parameter','approval');
      await page.click('#replay-start');
      await page.locator('#replay-output .replay-pair').waitFor();
      await snap('M'+(i+1)+'　'+name,text,'#replay');
    }
    await page.click('#extended-review summary');
    await page.locator('#extended-content [data-review="5"]').waitFor();
    await snap('更强对照与保留的问题','M5 的查询优势在共享销量检查后缩小。件单量核对提升了判断质量，也增加了读取次数。所有修复后的重跑都按回归解释。','#extended-review');
    return frames;
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
}
if(import.meta.main){
  const target=resolve(process.argv[2]??'dist/diagnosis-offline.html');
  const frames=await capture();
  await mkdir(dirname(target),{recursive:true});
  await writeFile(target,renderWalkthrough(frames));
  console.log('Saved',frames.length,'local application screenshots:',target);
}
