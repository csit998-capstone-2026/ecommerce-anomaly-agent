import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {start} from './operator-service.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import {versionOf} from '../src/runtime/requests.ts';
import {acceptBusinessInput} from '../src/runtime/intake.ts';
import {planRead,type ReadRoute} from '../src/algorithms/read-routing.ts';
import {suggestRetry} from '../scripts/retry-budget/recommend.ts';

// The adapter exposes a single recommendation for each sales attempt.
// All active/approval/version, time, quote, return and attempt checks remain
// in the real read controller. Only the test data provider sees this selector.
for(const event of ['same','cross','missing','revoked','changed','none','approval','down','drift','expired','reprice','partial','twice']){
  test('B03 B04 B25: two confirmations of one job only, authorization and retry spending under '+event,async t=>{
    const catalog=[{id:'A',cost:1,p:.90,group:'g'},{id:'B',cost:2,p:.95,group:'g'},{id:'C',cost:2,p:.80,group:'h'}];
    const chosen:string[]=[],advice:string[]=[],references:number[]=[];
    let captured='',extra=0;
    const {example,submit,finished,call}=await start(t,{
      snapshotProvider(data,version){
        assert.equal(version,captured);
        const tools=createSnapshotReadTools(data,version),base=tools.routing!.routes[0]!;
        let stale=false,priceLookups=0;
        const active=()=>catalog.slice(1)
          .filter(o=>event!=='none'&&(event!=='revoked'||o.id!=='C'))
          .map(o=>({...o,group:event==='missing'?undefined:o.group,cost:o.id==='C'&&event==='changed'?3:o.cost}));
        const suggest=()=>{
          if(!chosen.length)return planRead(catalog,3,2)?.ids[0];
          const v=suggestRetry(active(),2,catalog[0]!,version,'units_sold');
          advice.push(v.choice??'-');references.push(v.cap);
          return v.choice;
        };
        const routes:ReadRoute[]=catalog.map(row=>{
          const backup=row.id!=='A';
          return {...base,id:row.id,kind:'adapter',
            cost(metric){
              if(backup&&metric==='units_sold'&&event==='reprice'&&++priceLookups>1)return 3;
              return row.cost;
            },
            probability:()=>row.p,
            version:()=>backup&&(stale||event==='drift'&&chosen.length>0)?'new':version,
            adapter:{...base.adapter,
              sourceActive:key=>key!=='units_sold'?row.id==='A':row.id===suggest(),
              sourceState:()=>event==='down'&&backup?'unavailable':'healthy',
              queryPolicy:()=>({prerequisiteMet:true,businessRisk:event==='approval'&&backup?.85:.05}),
              async queryMetric(metric,signal){
                if(metric!=='units_sold'){extra++;return base.adapter.queryMetric(metric,signal)}
                chosen.push(row.id);
                if(!backup||event==='twice')throw Error('controlled temporary read failure');
                const rows=await base.adapter.queryMetric(metric,signal);
                if(event==='expired')stale=true;
                if(event==='partial')rows.pop();
                return rows;
              }
            }
          };
        });
        return {...tools,routing:{version,routes,budget:()=>3}};
      }
    });
    // Exercise both fixed buckets using deterministic synthetic inputs.
    const wantNear=event==='same';
    let body;
    for(let i=0;i<100;i++){
      const candidate={...example,provenance:'预算复核合成数据 '+i};
      const k=versionOf(acceptBusinessInput(candidate));
      const slot=hash('sha256',JSON.stringify(['retry-budget.v1',k,'units_sold','A']),'buffer')[0]!%64;
      if((slot<21)===wantNear){body=candidate;captured=k;break}
    }
    assert.ok(body);
    const dual=await Promise.all([submit('budget-'+event,body,captured),submit('budget-'+event,body,captured)]);
    assert.ok(dual.every(x=>x.status===202));assert.equal(dual[0]!.data.runId,dual[1]!.data.runId);
    const job=await finished(dual[0]!.data.statusUrl);
    const stats=(await call('/api/operations')).data;
    const denied=['none','approval','down','drift','reprice'].includes(event);
    const toB=['same','missing','revoked','changed'].includes(event);
    assert.deepEqual(chosen,denied?['A']:['A',toB?'B':'C']);
    assert.equal(new Set(chosen).size,chosen.length);
    assert.ok(chosen.length<=2);
    assert.equal(stats.counts.accepted,1);assert.equal(stats.counts.reads,chosen.length+extra);
    assert.equal(stats.counts.replayed,1);
    if(!denied){
      assert.deepEqual([...new Set(advice)],[toB?'B':'C']);
      assert.ok(references.every(v=>v===2));
    }
    const ok=['same','cross','missing','revoked','changed'].includes(event);
    if(ok){
      assert.equal(job.status,'completed');assert.equal(job.report.repairRounds,1);
      assert.equal(job.report.ranking[0].cause,'traffic_decline');
    }else{
      assert.ok(job.status==='failed'||job.report?.verification.status==='insufficient');
      if(event==='expired'||event==='partial')assert.equal(stats.integrity.rejected,1);
    }
  });
}
