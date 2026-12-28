import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {timeline,phases,screen,weekly,postOutcome,form,asCsv,type Signal} from '../scripts/retail/case.ts';
import {series,checkSeries} from '../scripts/retail/read.ts';
import {validateBusinessDataset} from '../src/data/json-tools.ts';

const week=(v:number)=>Array(7).fill(v) as number[];
const pair=(v:number)=>week(v).concat(week(v));
const b=pair(10),a=pair(8);
const stripe=(value:number)=>[100,...week(value).slice(1)];
const classify=(x:number[],y:number[],base=b)=>{
  const c=screen(0,'TX_1','A-1',base.concat(a));
  assert.equal(c.type,'main');
  return weekly(c,x.concat(y));
};

test('W12–W14: periods cover d1494 to d1941 once. Invalid phase, length, count or archive stops intake',async t=>{
  assert.deepEqual(phases('development'),[0,1]);assert.deepEqual(phases('confirmation'),[2,3,4,5,6,7]);
  for(const invalid of ['test','dev','all','development '])assert.throws(()=>phases(invalid as any));
  const days=Array.from({length:8},(_,i)=>timeline(i)).flat();
  assert.equal(days.length,448);assert.equal(days[0],'2015-03-02');assert.equal(days.at(-1),'2016-05-22');
  assert.equal(days[112],'2015-06-22');
  for(const [i,d] of days.entries())assert.equal(Date.parse(d),Date.parse(days[0]!)+i*86400000);
  for(const n of [-1,8,1.2])assert.throws(()=>timeline(n));
  const good=['TX_1','FOODS_1_001',Array(112).fill(12)];
  assert.equal(checkSeries(good,'development').length,3);
  for(const x of [['a',...good.slice(1)],['TX_1','',good[2]],good.slice(1),[...good,'extra'],[...good.slice(0,2),[]],
    ...[0.8,Number.NaN,'',null,-1,Number.MAX_SAFE_INTEGER].map(v=>[...good.slice(0,2),[v,...Array(111).fill(0)]])])
    assert.throws(()=>checkSeries(x,'development'));
  assert.throws(()=>checkSeries(good,'confirmation'));
  const temp=await mkdtemp(join(tmpdir(),'retail-test-'));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const bad=join(temp,'bad data.zip');await writeFile(bad,'bad archive');
  await assert.rejects(async()=>{for await(const _ of series(bad,'development'))assert.fail()},/archive|压缩包/);
});
test('W14: screen only sees the first 28 days, does not call unknown a zero and retains thin items',()=>{
  const group=(before:number[],low:number[])=>screen(3,'CA_2','01',before.concat(low)).type;
  assert.equal(group(pair(0),a),'zero');
  assert.equal(group(b,pair(9)),'main');
  assert.equal(group(b,[10,...pair(9).slice(1)]),'ordinary');
  assert.equal(group([14,...pair(0).slice(1)],pair(0)),'sparse');
  assert.equal(group([2,2,2,2,2,2,2,...week(0)],pair(0)),'main');
  assert.equal(group([1,...pair(0).slice(1)],pair(0)),'sparse');
  for(const x of [b,b.concat(a,[0]),[...b,...a.slice(1),null],[...b,...a.slice(1),0.25]])
    assert.throws(()=>screen(0,'CA_2','01',x as number[]));
  const packet=validateBusinessDataset(form(0,'CA_2','01',[...b,...a]));
  assert.ok(packet.synthetic===false);assert.equal(packet.observations.length,28);
  assert.ok(packet.observations.every(r=>r.metric==='units_sold'));
  assert.equal(packet.observations[27]!.observedDate,'2015-03-29');
  assert.equal(asCsv(0,'CA_2','01',pair(8)).trim().split('\n').length,15);
});
test('W15: strict cutoff, single spikes, relapse, late uptick and concentrated base use the actual recheck states',()=>{
  assert.equal(classify(week(9),week(9)).state,'below');
  assert.equal(classify(week(10),week(9)).state,'relapse');
  assert.equal(classify(week(9),week(10)).state,'later');
  const fragile=classify(stripe(6),week(10));
  assert.equal(fragile.state,'fragile');assert.equal(fragile.X,136);
  assert.equal(classify(week(10),week(10)).state,'steady');
  const ref=screen(6,'CA_2','01',[30,...pair(0).slice(1),...pair(0)]);
  assert.equal(weekly(ref,pair(10)).state,'limited');
  assert.throws(()=>weekly(screen(6,'CA_2','01',pair(10).concat(pair(11))),pair(12)));
  assert.throws(()=>weekly(ref,[...pair(1),...pair(2)]));
  assert.throws(()=>weekly(ref,pair(1).slice(1)));
});
test('W15/W17: hold future outcomes outside the signal. A different future changes only scoring',()=>{
  const c=classify(week(10),week(10));
  assert.equal(c.median,true);
  const old=structuredClone(c);
  assert.deepEqual(postOutcome(c.B,pair(12)),{both:true,total:true});
  assert.deepEqual(postOutcome(c.B,pair(9)),{both:false,total:false});
  assert.deepEqual(postOutcome(c.B,week(12).concat(week(7))),{both:false,total:true});
  assert.deepEqual(c,old);assert.ok(!('future'in c||'outcome'in c));
  assert.throws(()=>postOutcome(c.B,week(10)));
});
test('W20: 288 weekday patterns exercise the independent deletion oracle, including several spikes',()=>{
  for(let i=0;i<288;i++){
    const base=b.map((_,k)=>((k+3)*(i+1)+k%3)%27+1);
    const current=b.map((_,k)=>((i+8)*(k+1))%29+Number(k===i%14)*18);
    const c=screen(i%8,'TX_2','01',base.concat(pair(0)));
    const v:Signal=weekly(c,current);
    const sum=(s:number[])=>s.reduce((a,b)=>a+b,0);
    const take=[current.slice(0,7),current.slice(7)];
    const crosses=take.map(x=>sum(x)*20>9*sum(base));
    const stable=take.every(w=>w.every((_,k)=>20*sum(w.filter((_,j)=>j!==k))>9*sum(base.filter((_,j)=>j%7!==k))));
    assert.equal(v.state==='steady',crosses.every(Boolean)&&stable);
    assert.equal(v.sku,'01');
  }
});
