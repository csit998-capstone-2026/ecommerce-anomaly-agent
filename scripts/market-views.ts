import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import type {View} from './defense-board.ts';
import type {checkMarket} from './market-study.ts';
import type {Scenario} from './market/generate.ts';

const locked={
  'market-manifest':'3fd8a124c6eb0b79a78cfc8f12f15971b40223926086e8a9c51cf97720ce149a',
  'market-development':'51d4f522d4494a58a9ff47c99c0690007fc0758f37d1b8ac19481f97f8e753bb',
  'market-confirmation':'1930e201380711e6c8bb589b6a237e9aafc644ffcb26db86dbca128813b51bee',
  'market-http':'4d67d106f153c0b30d7a50809dea811ee924ff2f2dbc7a7f8b8d36ed214b344c',
};
const extra={
  'scripts/market-http.ts':'4d2d5e2d7adb3536595523a47678b44d7e4a3560c7d7a51ff9ca1a5d7cc6174b',
  'e2e/market-http.test.ts':'eda708f8f7388f35d476da3fa3ec1d469a236ce53d35d57c98c0bde28b8e92a7',
};
const labels:Record<Scenario,string>={
  natural:'自然波动',visits:'访客减少',payment:'支付率下降',supply:'缺货六天',higherPrice:'涨价',offerEnd:'优惠结束',
  basket:'件单量下降',joint:'访客与支付同期下降',latePrice:'低支付后涨价',lateSupply:'少访客后缺货',
  visitsHidden:'访客数据遮挡',supplyHidden:'库存数据遮挡',orderSpike:'对照期偶发大单',
};
type Result=Awaited<ReturnType<typeof checkMarket>>;
type Stats=Result['confirmation']['summary']['all'];
type Column=keyof Stats['methods'];
type Read=(name:string)=>Promise<Buffer>;

export async function marketViews(read:Read,runtime:string){
  const verify=async(file:string,digest:string)=>{
    const bytes=await read(file);
    assert.equal(hash('sha256',bytes),digest,file+' changed');
    return bytes;
  };
  const files=new Map<string,Buffer>();
  for(const [key,id] of Object.entries(locked))files.set(key,await verify('eval/results/'+key+'.json',id));
  const parse=(name:string)=>JSON.parse(files.get('market-'+name)!.toString('utf8'));
  const source:Result['freeze']['source']=parse('manifest').source;
  assert.equal(source.runtime,runtime);
  for(const [key,id] of Object.entries({...source.files,...extra}))await verify(key,id);
  const s:Result['confirmation']['summary']=parse('confirmation').summary;
  const dev:Result['development']['summary']=parse('development').summary;
  assert.deepEqual(s.cut,dev.cut);
  assert.equal(parse('http').runtime,runtime);
  const m4:View[]=[],m5:View[]=[];
  const sourceId='market-confirmation';
  const kind='内部随机订单模拟';
  const scope='96 个模拟商品各 13 种情景，共 1,248 例。两期各 14 天。已知主冲击至少解释一半少卖件数，才将单一方向列为目标。';
  const table=(form:Stats,key:Column,name:string)=>{
    const q=form.methods[key];
    return [name,q.correct,q.wrong,q.missed,q.stated,q.reads,q.cost];
  };
  const details=(a:Column,b:Column)=>Object.entries(s.byScenario).map(([key,q])=>
    [labels[key as Scenario],q.n,q.methods[a].correct,q.methods[b].correct,q.n-q.methods[b].correct]);
  const columns=['方法','正确动作','错误强判断','漏答','强判断','读取次数','模拟总费用'];
  const shared={source:sourceId,kind,scope,columns,base:0,pick:1,axis:1};
  const pair=(before:number,after:number)=>before+' → '+after;
  for(const [id,z,label] of [['timeline',s.all,'全部'],['low',s.byTier.low,'低流量'],
    ['medium',s.byTier.medium,'中流量'],['high',s.byTier.high,'高流量']] as const){
    const a=z.methods.allOld,b=z.methods.allTimeline;
    m4.push({...shared,id:'market-'+id,condition:'随机订单 · '+label,max:z.n,
      heading:'下单本身有波动，时序检查还能帮忙吗？',
      scope:id==='timeline'?scope:label+'组，32 个模拟商品各 13 种情景，共 416 例。该组包含在全部 1,248 例中。',
      method:'逐个模拟访客到店、下单和购买件数。给两组完全相同的六项数据，只切换时间线核查。',
      rows:[table(z,'allOld','关闭时序核查'),table(z,'allTimeline','开启时序核查')],
      ...(id==='timeline'?{details:details('allOld','allTimeline')}:{}),
      takeaway:'正确动作 '+pair(a.correct,b.correct)+'，错误强判断 '+pair(a.wrong,b.wrong)+'，读取量相同。',
      caveat:id==='timeline'?'低流量组正确数相同。96 个商品分层重采样后，整体正确率差的描述性区间为 +2.88 至 +4.33 个百分点。':
        '同一组商品反复接受不同干预。低流量组内两种方法都答对 280 例，该条件下没有净增益。'});
  }
  m4.push({...shared,id:'market-stability',condition:'随机订单 · 周内方向核验',max:s.all.n,kind:'试验候选，未启用',
    heading:'只凭几个低谷日，就应该锁定访客或支付吗？',
    method:'把两周数据按星期分组。逐组交换正负方向，若类似跌幅并不少见则暂缓。仅使用已读取的观测。两个分数下限只用另外 18 件开发商品选定。',
    rows:[table(s.all,'adaptive4','现版'),table(s.all,'stable','周内核验'),
      table(s.all,'scoreBest','分数 ≥ '+s.cut.best),table(s.all,'scoreMatched','分数 ≥ '+s.cut.matched),
      table(s.all,'screen','仅看销量门槛')],
    details:details('adaptive4','stable'),
    takeaway:'比现版多答对 10 例，错误强判断少 21 例，但另有 11 例本可判断却改为暂缓。',
    caveat:'候选错误强判断 93 例，严格分数对照为 91 例。开发组也未达采用条件。相对现版的正确率差区间跨过零，保留原策略。'});
  m4.push({...shared,id:'market-criteria',condition:'随机订单 · 目标敏感性',max:s.all.n,
    heading:'先出现的变化，一定解释了大部分降幅吗？',
    method:'保持预测、读取顺序和费用不变。只调整给模拟主冲击记为可支持方向的条件，比较至少解释一半和至少解释一件。',
    rows:[table(s.all,'adaptive4','至少解释一半'),table(s.loose,'adaptive4','至少解释一件')],
    takeaway:'同一批输出，放宽目标后正确数从 950 变为 980。54 例的参考动作改变，不能把差值记成算法提升。',
    caveat:'在先少访客后缺货的 96 例中，有 40 次首发方向判断符合宽松口径，未达到一半口径。'});
  for(const n of [4,2] as const){
    const a=`eligible${n}` as const,b=`adaptive${n}` as const;
    m5.push({...shared,id:'market-'+n,condition:'随机订单 · 最多补查 '+n+' 次',
      heading:'自然波动下，改变补查次序有何代价？',
      method:'先读销量与访客。主对照限制在相同候选内。另列费用优先参考，它可以选未读取的其他指标。实际工作台使用默认报价。',
      axis:n===2?1:6,...(n===4?{lower:true}:{max:s.all.n}),
      rows:[table(s.all,a,'候选内固定顺序'),table(s.all,b,'自适应补查'),table(s.all,`cheap${n}`,'低价优先')],
      details:details(a,b),
      takeaway:n===4?'两种顺序都正确 950 例，错误强判断均为 114 例。改进后少读 26 次，模拟总费用少 698。':
        '读取次数相同，正确数从 759 增至 782，错误强判断均为 63 例。相对同候选固定顺序，模拟总费用少 1,141。',
      caveat:n===4?'低价优先少 2 次错误强判断，且少答对 1 例，读取和总费用更高。模拟费用不等于真实延迟。':
        '低价优先只出现 25 次错误强判断，但有 457 次漏答。两次补查仍会漏掉大量本可判断的情景。'});
  }
  return {m4,m5,sources:locked};
}
