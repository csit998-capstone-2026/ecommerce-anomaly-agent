import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {once} from 'node:events';
import {dirname,resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {createAppServer} from '../src/server.ts';
import {localTokenizer} from '../src/experiments/replay.ts';
import {extendedReview} from '../src/experiments/review.ts';
import {assertVisible,chapters,checkFrames,inputs,renderWalkthrough,tourManifest,type Frame} from './walkthrough-view.ts';
export {renderWalkthrough} from './walkthrough-view.ts';

async function capture(){
  if(!(await extendedReview()).sourceCurrent)throw Error('Run npm run eval:extended first');
  const server=createAppServer({contextTokenCounter:await localTokenizer()});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address=server.address();
  if(!address||typeof address==='string')throw Error('Missing local port');
  const base='http://127.0.0.1:'+address.port;
  const browser=await chromium.launch().catch(e=>{server.close();throw e});
  try{
    const page=await browser.newPage({viewport:{width:1420,height:930},reducedMotion:'reduce',timezoneId:'Asia/Shanghai'});
    page.setDefaultTimeout(12000);
    const errors:string[]=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{
      if(new URL(route.request().url()).origin===base)return route.continue();
      errors.push('Unexpected non-local request');return route.abort();
    });
    const frames:Frame[]=[];
    let section=chapters[0]!;
    const snap=async(title:string,text:string,selector:string,checks:(string|RegExp)[])=>{
      const region=page.locator(selector||'body').first();
      await region.waitFor({state:'visible'});
      await page.evaluate(()=>document.fonts.ready.then(()=>true));
      assertVisible(title,await region.innerText(),checks);
      const image=selector?await region.screenshot({animations:'disabled'}):await page.screenshot({animations:'disabled'});
      assert.deepEqual(errors,[]);
      frames.push({section,title,text,image:'data:image/png;base64,'+image.toString('base64')});
    };
    const diagnose=async(id:string)=>{
      await page.click('[data-view="workbench"]');
      await page.selectOption('#demo-sample',id);
      const submitted=page.waitForRequest(r=>r.method()==='POST'&&r.url()===base+'/api/runs');
      await page.click('#demo-run');
      const request=await submitted;
      await page.locator('#demo-feedback').filter({hasText:'示例诊断完成'}).waitFor();
      return request;
    };
    const operations=async()=>await (await fetch(base+'/api/operations')).json();
    const report=async()=>await (await fetch(new URL((await page.getAttribute('#result-download','href'))!,base))).json();
    const overview='#result-overview';
    await page.goto(base+'/#assistant');
    await page.locator('#api-status:not(.loading)').waitFor();
    await snap('从一个经营问题开始','在问答入口导入商品日报，也可以直接试用合成示例。问答只使用已有报告和本地规则。','',
      ['这件商品为什么卖少了','导入经营报表','试用合成示例']);
    await page.click('#assistant-workbench-link');
    await page.waitForSelector('#demo-run:enabled');
    await snap('先确定商品和对照日期','选择一家店的一件商品，核对对照期和观察期。快速体验可直接运行内置样例。','',
      ['快速体验','导入按日经营报表']);
    await diagnose('02');
    await snap('销量下降，库存何时归零？','合成示例 02。日均销量下降 91.4%，访客下降 69.7%。部分日期有访客却没有成交，系统追加查询可售库存。',overview,
      ['-91.4%','-69.7%','有访客但成交归零','随后补查可售库存']);
    await snap('用两天的记录交叉核对','5 月 28 日卖出 59 件，库存仍有 96 件。6 月 1 日库存与销量才一同归零，断货可能加重了已经出现的下跌。',
      '#event-sequence',[/05-28.*59 件.*96 件.*06-01.*库存 0 件/s]);
    await snap('把趋势和证据放在一起看','两条曲线分别按自身最高值缩放。先检查时间顺序，再看每项证据支持或反对哪种解释。候选得分不能当作概率。',
      '#diagnosis .analysis-grid',['商品经营趋势','访客']);
    await page.click('#result-ask');
    await page.click('[data-question="主要证据有哪些？"]');
    await page.click('[data-question="有没有反对证据？"]');
    await page.locator('.assistant-references').last().filter({hasText:'ev-stockout-2'}).waitFor();
    await snap('追问一条反对证据','追问“有没有反对证据？”。缺货比异常晚出现，单靠缺货无法解释最初几天。引用可以回到本次运行的记录。',
      '#assistant-messages',['反对证据','ev-stockout-2']);

    section=chapters[1]!;
    await diagnose('04');
    await snap('降幅很大也可以暂不归因','合成示例 04。访客与库存资料不足。先核对缺口，再判断经营原因。',overview,['-69.6%','暂不归因','2 / 4']);
    await diagnose('basket');
    await snap('订单没少，为什么少卖了？','同星期对齐的 8 个可比日中，两期各 97 单，每单件数从 3 降到 1。先核对组合装与统计口径。',overview,
      ['8 个可比日','97 → 97 单','3 → 1 件']);
    const gap=await diagnose('gap');
    const parent=await report();
    assert.deepEqual(parent.verification.timingGap.metrics,['price']);
    await snap('起跌日究竟缺哪一项？','11 月 4 日已经记录未促销，缺的是当天的价格。后续调价不能单独解释更早的下跌。',overview,
      ['2024-11-04','起跌日缺少价格记录','未促销','暂不归因']);
    await page.click('#supplement-form summary');
    await page.click('#fill-demo');
    const before=await operations();
    await page.click('#revision-preview');
    await page.waitForSelector('#revision-confirm:visible');
    assert.equal((await operations()).counts.accepted,before.counts.accepted);
    await snap('先预览，再确认','示例补入 415 元。预览只核对 11 月 4 日的记录，不产生诊断任务。正式使用时需从自己的台账核实。','#supplement-form',
      ['2024-11-04','415 元','确认并重新诊断','另存补查后的输入']);
    await page.click('#revision-confirm');
    await page.waitForSelector('#result-overview[data-outcome="investigate"]');
    const child=await report();
    assert.equal(child.revision.parentRunId,parent.runId);
    assert.equal(child.revision.parentVersion,parent.inputVersion);
    assert.notEqual(child.inputVersion,parent.inputVersion);
    assert.deepEqual(await (await fetch(base+'/api/runs/'+parent.runId+'/report')).json(),parent);
    await snap('补查后，先核对转化下降','补入当天报价后，显示连续有货日的支付转化已先下降。上版保持原样，可以查看补查前后的差别。',overview,
      ['暂不归因 → 有优先排查方向','查看上版','转化下降','连续有货日']);
    const headers=gap.headers(),key=headers['idempotency-key'];
    assert.ok(key&&headers['x-input-version']===parent.inputVersion);
    const one=await operations();
    const response=await fetch(base+'/api/runs',{method:'POST',headers:{
      'Content-Type':'application/json','Idempotency-Key':key,'X-Input-Version':parent.inputVersion,
      ...(headers['x-run-policy']?{'X-Run-Policy':headers['x-run-policy']}:{}),
    },body:gap.postData()});
    assert.equal(response.status,202);
    const receipt=await response.json(),two=await operations();
    assert.ok(receipt.replayed&&receipt.runId===parent.runId);
    assert.equal(two.adapters.calls,one.adapters.calls);
    assert.equal(two.counts.accepted,one.counts.accepted);
    assert.equal(two.counts.replayed,one.counts.replayed+1);
    assert.equal(two.counts.completed,5);
    await page.click('#operations > summary');
    await page.locator('#operations-stamp').filter({hasText:/更新于/}).waitFor();
    await snap('一次重试会多跑一次吗？','脚本用同一键和同一份输入重试。服务返回原任务，复用计数增加 1，已完成仍为 5，指标读取次数未增加。这是单机演练。','#operations',
      [/已完成\s*5/,/重复请求复用\s*1/,'复核提交 1 次']);
    await page.click('#operations > summary');
    await page.setInputFiles('#dataset-file','examples/onset-review.json');
    await page.click('#run-button:enabled');
    await page.click('#onset-review summary');
    await snap('哪一条历史记录会改变初跌日？','假设不计 1 月 10 日的 406 件，首个越过门槛的日期从 24 日变到 25 日。这只是核对线索，原记录仍然保留。','#onset-review',
      ['2025-01-10','406 件','2025-01-24','2025-01-25']);
    await diagnose('uci');
    await snap('真实交易能验证到哪一步？','Chen (2015) · UCI Online Retail · CC BY 4.0。两期各有 4 天缺报。缺日保留为未知，未提供经营根因标签。',overview,
      ['销量缺报 8 天','对照期 4 天','观察期 4 天','UCI Online Retail']);

    section=chapters[2]!;
    await page.click('[data-view="experiments"]');
    await page.locator('[data-mock-module="1"]').waitFor();
    if(await page.locator('#mock-comparison .mock-warning').count())throw Error('Refresh main comparison before capture');
    await snap('从五个模块选择一项复现','主表使用 324 个合成评测输入，M4 和 M5 共用 72 个经营案例。后面逐项运行单个样例。','#mock-comparison',
      ['324','72']);
    const examples:[string,string,string[]][]=[
      ['局部修复','访客查询暂时失败，整轮重启读 5 次，局部重跑读 4 次，销量结果能够复用。',['工具读取 5 次','工具读取 4 次']],
      ['正文预算','预算为 32 Token。按密度估算选出的正文实测 52，按本地分词结果选择后为 27。这里没有外部模型调用。',['52 / 32','27 / 32']],
      ['调用前检查','同一库存工具，正常请求读取 1 次，高风险请求提示审批且未读库存。审批只做决策演示。',['读取库存 1 次','申请审批','读取库存 0 次']],
      ['时序排序','加入事件日期后，较晚出现的缺货退居其次，访客下降排到第一。这里只比较一个案例。',['首位为缺货','首位为访客流量下降']],
      ['核验与补查','为解释早于缺货的异常，追加一次促销查询。读数从 3 增至 4，换来更早的解释线索。',['3 次查询','4 次查询','促销状态']],
    ];
    for(const [i,[title,text,checks]] of examples.entries()){
      await page.click('[data-mock-module="'+(i+1)+'"]');
      if(i===1)await page.selectOption('#replay-parameter','32');
      if(i===2)await page.selectOption('#replay-parameter','approval');
      await page.click('#replay-start');
      await page.locator('#replay-output .replay-pair').waitFor();
      await snap('M'+(i+1)+'　'+title,text,'#replay',checks);
    }
    section=chapters[3]!;
    const comparisons:[string,string,string,string[]][]=[
      ['当前任务图的限制','当前四节点图中，关键路径排序相对立即补位耗时增加 0.48%。扩展任务图的提升不能直接套用。','current',['四节点','0.48%','没有加速']],
      ['小预算下的双侧证据','32 Token 下，223 份有双方证据的报告中，类别均衡保留 145 份，按报告选择保留 175 份。未评估外部模型。','32',['223','145','175']],
      ['成本与成功率的取舍','模拟路径的平均成本从 6.2447 降至 4.3241，成功率从 88.55% 降到 88.40%。目标成功率不代表实测结果。','all',['88.40%','88.55%','6.2447','4.3241']],
      ['同样读取六项的对照','48 个模拟商品各 20 种情形。加入时序判断后，960 例中的正确决定从 807 增至 900。也计入正常和暂缓。','six',['960','807','900']],
      ['在正确决定数相同时比较成本','最多补查 4 次的两种方案均判断正确 947 例。相同候选下，定向补查少读 55 次，仍有 13 个情景未答对。','4',['947','55 次','模拟']],
    ];
    for(const [i,[title,text,condition,checks]] of comparisons.entries()){
      await page.locator('[data-study-module]').nth(i).click();
      await page.selectOption('#study-condition',condition);
      await snap('M'+(i+1)+'　'+title,text,'#operator-review',checks);
    }
    return frames;
  }finally{
    await browser.close();server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
}

if(import.meta.main){
  const arg=process.argv[2];
  if(arg==='--check'){
    const html=await readFile(new URL('../offline/diagnosis-current.html',import.meta.url),'utf8');
    const checked=await checkFrames(html);
    console.log('Verified',checked.frames.length,'local screenshots',checked.digest);
  }else{
    const target=resolve(arg??'dist/diagnosis-offline.html');
    const before=await inputs();
    const html=renderWalkthrough(await capture());
    const manifest=await tourManifest(html);
    assert.deepEqual(before,manifest.source);
    await mkdir(dirname(target),{recursive:true});
    await writeFile(target,html);
    await writeFile(target+'.json',JSON.stringify(manifest,null,2)+'\n');
    console.log('Saved',manifest.frames.length,'local application screenshots:',target);
  }
}
