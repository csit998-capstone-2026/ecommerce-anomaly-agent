import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {hash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {signature,summarizeSoak} from '../scripts/operator-soak.ts';
import {checkTiming} from '../scripts/soak-clock.ts';
import {inspectSoak} from '../scripts/inspect-soak.ts';

const path='eval/archive/operator-interrupted.ndjson';
const original=readFileSync(path);
const [header,...rows]=original.toString().trimEnd().split('\n').map(s=>JSON.parse(s));
const encode=(...lines:unknown[])=>Buffer.from(lines.map(l=>JSON.stringify(l)+'\n').join(''));
function closed(){
  const group=rows.slice(0,6),h=structuredClone(header);
  h.options.rounds=group.length;
  const footer={complete:true,finishedAt:new Date(group.at(-1).end).toISOString(),
    rowsHash:hash('sha256',JSON.stringify(group)),summary:summarizeSoak(group)};
  return {h,group,footer};
}
test('R197/198: preserve incomplete progress and expose exact coverage instead of claiming completion',()=>{
  const r=inspectSoak(original);
  assert.equal(r.state,'unfinished');
  assert.equal(r.finished,373);
  assert.equal(r.planned,2270);
  assert.equal(r.summary?.responses,11962);
  assert.equal(r.summary?.renewals,17);
  assert.equal(r.summary?.cellsCovered,59);
  assert.equal(r.uncovered.length,6);
  assert.equal(r.longGaps,0);
  assert.deepEqual(r.early,[{wave:270,actualMs:29984}]);
  assert.equal(r.trailingBytes,0);
  const onlyHead=inspectSoak(encode(header));
  assert.equal(onlyHead.finished,0);
  assert.equal(onlyHead.uncovered.length,65);
  const cut=inspectSoak(original.subarray(0,-1));
  assert.equal(cut.finished,372);
  assert.ok(cut.trailingBytes>0);
  assert.equal(inspectSoak(encode(header,rows[0],{complete:false,finishedAt:new Date(rows[0].end).toISOString(),error:'Error'})).state,'failed');
});
test('R198/199: finish evidence, timestamps and source identity are mandatory for a closed ledger',()=>{
  const {h,group,footer}=closed();
  const bytes=()=>encode(h,...group,footer);
  assert.equal(inspectSoak(bytes()).state,'closed');
  const base=encode(h,...group);
  assert.equal(inspectSoak(base).state,'unfinished');
  assert.throws(()=>inspectSoak(Buffer.concat([bytes(),Buffer.from('x')])));
  for(const changed of [{rowsHash:'00'},{finishedAt:h.startedAt},{summary:{...footer.summary,complete:5}}]){
    assert.throws(()=>inspectSoak(encode(h,...group,{...footer,...changed})));
  }
  assert.throws(()=>inspectSoak(encode(header,...group,footer)));
  const later={...rows[1],at:rows[1].at+100000,end:rows[1].end+100000};
  assert.equal(inspectSoak(encode(header,rows[0],later)).longGaps,1);
  assert.equal(inspectSoak(encode(header,rows[0],{...rows[1],at:rows[1].at-300})).early.length,1);
  const irregular=structuredClone(group);
  irregular[1].at-=300;
  const stamped={...footer,rowsHash:hash('sha256',JSON.stringify(irregular)),summary:summarizeSoak(irregular)};
  assert.throws(()=>inspectSoak(encode(h,...irregular,stamped)));
  assert.throws(()=>inspectSoak(encode(header,...group,group[0])));
  assert.throws(()=>inspectSoak(encode({...h,source:{...h.source,files:['../outside']}},...group,footer)));
  assert.throws(()=>inspectSoak(encode({...h,sources:h.sources.toReversed()},...group,footer)));
  assert.throws(()=>inspectSoak(Buffer.from('not json\n')));
  assert.throws(()=>inspectSoak(Buffer.concat([base,Buffer.from('\n')])));
  assert.throws(()=>inspectSoak(Buffer.concat([base,Buffer.from('{"bad":\n')])));
  assert.throws(()=>inspectSoak(bytes().subarray(0,12)));
});
test('R206: v3 reports require the current source and a matching independent monotonic timing summary',async()=>{
  const {h,group,footer}=closed();
  const source=await signature();
  const newer={...h,format:'998-soak-v3',source};
  const waves=group.map((r,i)=>({...r,tick:30000*i+50,endTick:30000*i+50+r.end-r.at,rechecks:0,renewTickAge:0}));
  const report={...footer,timing:checkTiming(waves,30000),rowsHash:hash('sha256',JSON.stringify(waves))};
  const bytes=encode(newer,...waves,report);
  assert.throws(()=>inspectSoak(bytes));
  assert.equal(inspectSoak(bytes,source).state,'closed');
  assert.equal(inspectSoak(encode(newer,...waves),source).timing.minMonotonicGapMs,30000);
  assert.throws(()=>inspectSoak(encode(newer,...waves,{...report,timing:{...report.timing,rechecks:1}}),source));
  assert.throws(()=>inspectSoak(bytes,{...source,digest:'0'.repeat(64)}));
});
test('R200/201: inspection does not write to the interrupted file and never returns success for a prefix',()=>{
  const result=spawnSync(process.execPath,['scripts/inspect-soak.ts',path],{encoding:'utf8'});
  assert.equal(result.status,2);
  assert.match(result.stdout,/未结束/);
  assert.match(result.stdout,/373.*2270/);
  assert.match(result.stdout,/270.*29984/);
  assert.doesNotMatch(result.stdout,/\.ts"|examples\/joint|skuId|storeId|observations/);
  assert.deepEqual(readFileSync(path),original);
});
