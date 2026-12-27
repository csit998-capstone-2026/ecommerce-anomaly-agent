import assert from 'node:assert/strict';
import {test} from 'node:test';
import {start} from './operator-service.ts';
import {choose,type Offer} from '../scripts/grouped-routing.ts';
import {createSnapshotReadTools} from '../src/data/snapshot-tools.ts';
import type {ReadRoute} from '../src/algorithms/read-routing.ts';

// The test installation exposes just the recommended route for each attempt.
// Actual authorization, accounting, snapshot checks and return validation still occur in the app.
for(const event of ['ok','approval','offline','cost','version','during','tampered']){
  test('R231: guarded recommendation passes through real HTTP workflow and respects '+event,async t=>{
    const attempts:string[]=[];
    const catalog:Offer[]=[{id:'a',cost:1,p:.9,group:'g'},{id:'b',cost:2,p:.95,group:'g'},
      {id:'c',cost:5,p:.8,group:'h'}];
    const {call,submit,finished}=await start(t,{
      snapshotProvider(data,version){
        const tools=createSnapshotReadTools(data,version);
        const initial=tools.routing!.routes[0]!;
        let stale=false,priceChecks=0;
        const allowed=()=>{
          const previous=attempts.length?catalog[0]:undefined;
          return choose(catalog,previous?5:6,'both',previous);
        };
        const routes:ReadRoute[]=catalog.map(x=>({
          ...initial,id:x.id,kind:'adapter',cost(metric){
            if(metric==='units_sold'&&x.id==='c'&&event==='cost')return ++priceChecks===1?5:6;
            return x.cost;
          },probability:()=>x.p,
          version(){return x.id==='c'&&(event==='version'||stale)?'changed':version},
          adapter:{...initial.adapter,
            sourceActive:metric=>metric==='units_sold'?x.id===allowed():x.id==='a',
            sourceState:()=>event==='offline'&&x.id==='c'?'unavailable':'healthy',
            queryPolicy:()=>({prerequisiteMet:true,businessRisk:event==='approval'&&x.id==='c'?.8:.1}),
            async queryMetric(metric,signal){
              if(metric!=='units_sold')return initial.adapter.queryMetric(metric,signal);
              attempts.push(x.id);
              if(x.id==='a')throw Error('simulated source failure');
              const rows=await initial.adapter.queryMetric(metric,signal);
              if(event==='during')stale=true;
              if(event==='tampered')rows.pop();
              return rows;
            },
          },
        }));
        return {...tools,routing:{version,routes,budget:()=>6}};
      }
    });
    const job=await finished((await submit('group-'+event)).data.statusUrl);
    const stats=(await call('/api/operations')).data;
    assert.deepEqual(attempts,['approval','offline','cost','version'].includes(event)?['a']:['a','c']);
    assert.ok(attempts.reduce((s,id)=>s+catalog.find(x=>x.id===id)!.cost,0)<=6);
    if(event==='ok'){
      assert.equal(job.status,'completed');
      assert.equal(job.report.repairRounds,1);
      assert.equal(job.report.ranking[0].cause,'traffic_decline');
    }else{
      assert.ok(job.status==='failed'||job.report?.verification.status==='insufficient');
      if(event==='during'||event==='tampered')assert.equal(stats.integrity.rejected,1);
    }
  });
}
