import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nextBoundary,audit} from '../scripts/day-check/audit.ts';

const target=Date.parse('2026-12-27T16:00:00Z'),digest='3'.repeat(64);
const stamp=target-3610000,first='2026-12-27',next='2026-12-28';
function fixture():any[]{
  return [{stage:'start',target,digest,browser:'143.0.1.2',mode:'natural'},
    ...['early','before','after','restored'].map((stage,i)=>({
      stage,views:[0,1,2].map(j=>{
        const later=i>1&&j!==2;
        return {at:[stamp,target-5000,target+5000,target+55000][i],day:later?next:first,
          counts:[2,Number(later),1,1],only:later?2:1,editor:true,filter:true,visible:true,focus:true,
          connection:j===1&&(i===1||i===2)};
      })
    })),{stage:'end',elapsed:3665000,unchanged:true,windows:[0,1,2].map(j=>({
      change:j===2?[]:[{at:target+10,day:next}],lists:j===1?4:1,stats:j===1?118:122,
      failures:j===1?3:0,errors:0,other:0,writes:0
    }))}];
}
const review=(rows:any[])=>audit(rows.map(x=>JSON.stringify(x)+'\n').join(''),digest,'natural');
test('F51/F56: the local boundary must be upcoming and leave one full hour of observation',()=>{
  assert.equal(nextBoundary(stamp),target);
  assert.throws(()=>nextBoundary(target-5000));
  assert.throws(()=>nextBoundary(target+5000));
  assert.equal(nextBoundary(Date.parse('2026-12-31T14:23:44Z')),Date.parse('2026-12-31T16:00:00Z'));
});
test('F52–F59: three windows, online, offline and no date change, scored separately from timing',()=>{
  const r=review(fixture());
  assert.equal(r.status,'complete');
  assert.deepEqual(r.lagMs,[10,10,null]);
  for(const edit of [
    (a:any[])=>a[5].windows[0].change[0].at=target-1,
    (a:any[])=>a[5].windows[1].change[0].at=target+2001,
    (a:any[])=>a[5].elapsed+=3333,
    (a:any[])=>a[2].views[1].at-=2200,
    (a:any[])=>a[5].windows[2].stats=110,
    (a:any[])=>a[1].views[1].at+=30000
  ]){
    const a=fixture();edit(a);const r=review(a);
    assert.equal(r.status,'timing-failed');assert.deepEqual(r.issues,[]);
  }
  for(const edit of [
    (a:any[])=>a[5].windows[2].change.push({at:target,day:next}),
    (a:any[])=>a[2].views[1].connection=false,(a:any[])=>a[4].views[1].connection=true,
    (a:any[])=>a[3].views[1].day=first,(a:any[])=>a[4].views[2].only=2,
    (a:any[])=>a[5].windows[0].writes++,(a:any[])=>a[5].windows[0].lists++,
    (a:any[])=>a[5].windows[1].failures=1,(a:any[])=>a[5].unchanged=false,
    (a:any[])=>a[1].views[0].editor=false,(a:any[])=>a[2].views[0].focus=false,
    (a:any[])=>a[4].views[2].counts[3]=0,(a:any[])=>a[5].windows[1].other++
  ]){
    const a=fixture();edit(a);assert.equal(review(a).status,'functional-failed');
  }
});
test('F57/F58: incomplete prefixes are not runs and reconstruction cannot alter the mode or protocol',()=>{
  for(let n=1;n<6;n++)assert.equal(review(fixture().slice(0,n)).status,'unfinished');
  for(const edit of [
    (a:any[])=>a[0].digest='9'.repeat(64),(a:any[])=>a[0].mode='controlled',
    (a:any[])=>a[2].views.pop(),(a:any[])=>a[4].views[0].note='unexpected',
    (a:any[])=>a[0].target+=100,(a:any[])=>a[3].stage='before',
    (a:any[])=>a[5].windows[1].errors=-2,(a:any[])=>a[5].windows[1].lists=1.5
  ]){
    const a=fixture();edit(a);assert.throws(()=>review(a));
  }
});
