// Reproduce the desktop example. Optional M1..M5 prints only that module's
// real call arguments and results as JSON, including any follow-up rounds.
import {create,modules,StoreData} from '../frontend/store.mjs';

const [target,...extra] = process.argv.slice(2);
const id = target?.toLowerCase();
if (extra.length || (id !== undefined && !Object.hasOwn(modules,id))) {
  console.error('用法  node scripts/demo-flow.mjs [M1|M2|M3|M4|M5]');
  process.exitCode = 1;
} else if (id) {
  const calls = [];
  const method = {m1:'detect',m2:'plan',m3:'pack',m4:'rank',m5:'verify'}[id];
  const engine = create({[id]:{[method](input) {
    const output = modules[id][method](input);
    calls.push({module:id.toUpperCase(),method,input,output});
    return output;
  }}});
  engine.run(StoreData.demo());
  console.log(JSON.stringify(calls,null,2));
} else {
  const report = create().run(StoreData.demo());
  const {shop,comparison,dates,base,current,loss,flow,review} = report;
  console.log(shop,'· 合成日报 · 离线演示');
  console.log(comparison[0], '至', comparison.at(-1), '与', dates[0], '至', dates.at(-1));
  console.log('销量',base,'→',current,'件，少卖',loss,'件');
  for (const {stage,...details} of flow) console.log(stage,JSON.stringify(details));
  for (const t of review.trace) {
    console.log(t.id,t.group.label,t.date,t.before.decision,'→',t.after.decision);
  }
  console.log('核验结果');
  for (const r of review.ranked) console.log(r.group.label,r.title,r.score,'分',r.decision);
  console.log('需要查看某一步时运行 node scripts/demo-flow.mjs M2，将 M2 换为相应的模块编号。');
}
