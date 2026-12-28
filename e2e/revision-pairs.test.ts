import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pairedFile} from '../scripts/revision-pairs/browser.ts';
import {createReviewService} from '../scripts/revision-pairs/service.ts';
import {makeChange,twin} from '../scripts/revision-pairs/cases.ts';
import {verifyUpdate} from '../scripts/revision-pairs/compare.ts';
import {casesFor} from '../scripts/market/generate.ts';

test('L52–59: pair the delivered offline worker with real HTTP revision receipts and two successive changes',async()=>{
  const sample=casesFor('development',8);
  const http=await createReviewService();
  try{
    await pairedFile(async open=>{
      const plain=sample.find(e=>e.truth.scenario==='natural')!.input;
      const single=await http.diagnose(plain);
      const baseline=await open(plain,single.report);
      assert.deepEqual(baseline,{plan:single.supplementPlan,progress:[]});
      let input=sample.find(e=>e.truth.scenario==='supplyHidden')!.input;
      const mask=twin(sample,input)!;
      let parent=await http.diagnose(input);
      assert.ok(parent.supplementPlan.total>1);
      for(const n of [1,2]){
        const patch=makeChange(input,mask,parent.supplementPlan,n);
        const [web,local]=await Promise.all([http.amend(parent,patch),open(input,parent.report,patch)]);
        const pair={input,parent,web,local,patch};
        const x=verifyUpdate(pair);
        assert.equal(x.child.inputVersion,web.job.inputVersion);
        assert.equal(x.child.inputVersion,local.view.inputVersion);
        assert.equal(web.job.report.revision.sequence,n);
        assert.ok(patch.entries.every(r=>r.value===0));
        assert.ok(local.view.delta.remaining===(n===1?5:0));
        assert.match(x.fingerprint,/^[a-f0-9]{64}$/);
        for(const alter of [
          p=>p.local.paired=false,p=>p.local.rejected=false,p=>p.local.confirmations=1,
          p=>p.local.progress.pop(),p=>p.local.view.runId=p.web.job.runId,
          p=>p.local.view.delta.remaining++,p=>p.local.view.delta.previous.missing++,
          p=>p.local.report.revision.sequence++,p=>p.local.report.recommendation='changed',
          p=>p.local.report.inputVersion=p.parent.inputVersion,
          p=>p.local.preview.ticket.intentVersion=p.parent.inputVersion,
          p=>p.local.report.evidence.pop(),p=>p.local.replies[0].referenceIds.push('foreign'),
          p=>p.local.former.observations.shift(),p=>p.local.source.observations[0].value++,
          p=>p.web.job.report.revision.parentRunId=p.web.job.runId,
          p=>p.web.job.supplementPlan.total++,p=>p.web.replies[1].answer='mismatch'
        ] as ((v:any)=>unknown)[]){
          const bad=structuredClone(pair);alter(bad);
          assert.throws(()=>verifyUpdate(bad),String(alter));
        }
        input=x.input;parent=x.child;
      }
      const t=await http.check();
      assert.deepEqual([t.completed,t.revisions,t.replayed,t.receipts,t.conflicts,t.preconditionFailed],[4,2,4,2,2,2]);
    });
  }finally{await http.close()}
});
