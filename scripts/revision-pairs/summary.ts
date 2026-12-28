import {isDeepStrictEqual as same} from 'node:util';
import assert from 'node:assert/strict';
import {digestOf} from '../../src/runtime/requests.ts';
import {triple} from './compare.ts';

export const design={market:1248,historical:288,public:60,stress:96};
export const summary=(r:any)=>({judgment:triple(r),reads:r.queriedMetrics.length,repairs:r.repairRounds});
export type Row=ReturnType<typeof summary>&{
  version:string;proof:string;slots:number;conflict:number;mask:null|{metric:string;reason:string;days:number};
  steps:(ReturnType<typeof summary>&{count:number;zero:number;replaced:number;left:number;kept:number})[];
  end:boolean;control:ReturnType<typeof summary>|null;
};
const integer=(n:number)=>assert.ok(Number.isSafeInteger(n)&&n>=0);
const routes=['normal','joint','incomparable','investigate','uncertain'];
const causes=['traffic_decline','stockout','price_or_promotion_change','conversion_decline'];
const names=['stock_on_hand','visitors','price','units_sold','promotion_active','paid_orders'];
const code=(s:string)=>assert.match(s,/^[a-f0-9]{64}$/);
function check(v:ReturnType<typeof summary>){
  integer(v.reads);integer(v.repairs);
  assert.ok(v.reads>=1&&v.reads<=12&&v.repairs<=v.reads);
  const [z,x,y]=v.judgment;
  assert.ok(v.judgment.length===3&&routes.includes(z));
  assert.ok((z==='investigate'?causes.includes(x):x===null)&&(y===null||causes.includes(y)));
}
export function total(rows:Row[]){
  const t={parents:rows.length,slots:0,withGaps:0,conflicts:0,capped:0,
    available:0,started:0,completed:0,noCandidate:0,partial:0,oneEnough:0,
    beforeMatched:0,firstMatched:0,lastMatched:0,gained:0,lost:0,retained:0,neither:0,
    revisions:0,selected:0,appended:0,replaced:0,zeros:0,kept:0,
    parentReads:0,childReads:0,controlReads:0,repairs:0};
  for(const row of rows){
    check(row);integer(row.slots);integer(row.conflict);code(row.version);code(row.proof);
    const {steps,mask,end,control}=row;
    assert.ok(typeof end==='boolean'&&Array.isArray(steps)&&steps.length<=2);
    assert.equal(end,control!==null);
    t.slots+=row.slots;t.conflicts+=row.conflict;t.parentReads+=row.reads;t.repairs+=row.repairs;
    if(row.slots)t.withGaps++;
    if(row.slots>60)t.capped++;
    if(!mask){assert.equal(mask,null);assert.ok(!end&&!steps.length);continue}
    assert.ok(names.includes(mask.metric)&&['absent','stale','error','missing'].includes(mask.reason));
    integer(mask.days);assert.ok(mask.days>0&&mask.days<=14);
    assert.ok(row.slots===mask.days||row.slots===0);
    assert.equal(steps.length===0,row.slots===0);
    t.available++;
    if(!steps.length){assert.ok(!end);t.noCandidate++;continue}
    t.started++;
    let remaining=mask.days;
    for(const [i,step] of steps.entries()){
      check(step);for(const n of [step.count,step.zero,step.left,step.kept,step.replaced])integer(n);
      assert.equal(step.count,i===0?1:remaining);remaining-=step.count;
      assert.ok(step.count>0&&step.zero<=step.count&&step.replaced<=step.count);
      assert.ok(step.left===remaining||step.left===0);
      if(step.left)assert.ok(i===0&&steps.length===2);
      if(i!==0)assert.equal(steps[0]!.left,step.count);
      t.revisions++;t.selected+=step.count;t.appended+=step.count-step.replaced;t.replaced+=step.replaced;
      t.zeros+=step.zero;t.kept+=step.kept;t.childReads+=step.reads;t.repairs+=step.repairs;
    }
    assert.equal(end,!remaining);
    if(!control){t.partial++;continue}
    check(control);t.controlReads+=control.reads;t.repairs+=control.repairs;
    t.completed++;
    if(steps.length===1)t.oneEnough++;
    const before=same(row.judgment,control.judgment),last=same(steps.at(-1)!.judgment,control.judgment);
    if(before)t.beforeMatched++;
    if(same(steps[0]!.judgment,control.judgment))t.firstMatched++;
    if(last)t.lastMatched++;
    if(before){if(last)t.retained++;else t.lost++}
    else if(last)t.gained++;
    else t.neither++;
  }
  assert.equal(t.started,t.partial+t.completed);assert.equal(t.available,t.started+t.noCandidate);
  assert.equal(t.beforeMatched+t.gained-t.lost,t.lastMatched);
  assert.equal(t.neither+t.gained+t.lost+t.retained,t.completed);
  return t;
}
export type Group={family:string,rows:Row[],totals:ReturnType<typeof total>};
export function validate(data:any,counts:Record<string,number>=design){
  const {groups,totals}=data;
  const versions=new Set(),proofs=new Set(),all:Row[]=[];
  assert.equal(groups.length,Object.keys(counts).length);
  for(const [i,g] of (groups as Group[]).entries()){
    assert.deepEqual([g.family,g.rows.length],Object.entries(counts)[i]);
    assert.deepEqual(total(g.rows),g.totals);
    for(const row of g.rows){
      assert.ok(!versions.has(row.version)&&!proofs.has(row.proof));
      versions.add(row.version);proofs.add(row.proof);all.push(row);
      if(g.family==='market'&&row.mask){
        assert.ok(['visitors','stock_on_hand'].includes(row.mask.metric));
        assert.equal(row.mask.reason,'missing');assert.ok(row.mask.days>=6);
      }else if(g.family==='stress')assert.equal(row.mask?.days,1);
      else assert.equal(row.mask,null);
    }
  }
  assert.deepEqual(total(all),totals);
  const {revisions,completed,parents,parentReads,childReads,controlReads,repairs}=totals;
  assert.deepEqual(data.service,{completed:parents+completed+revisions,revisions,reads:parentReads+childReads+controlReads,
    repairs,preconditionFailed:revisions,replayed:2*revisions,conflicts:revisions,receipts:revisions});
  assert.equal(data.digest,digestOf(groups));
  if(same(counts,design)){
    assert.equal(groups[0].totals.available,192);assert.equal(groups[3].totals.available,96);
    assert.ok(revisions>=2&&totals.zeros&&totals.replaced&&totals.appended);
  }
}
