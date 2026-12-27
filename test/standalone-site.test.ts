import test from 'node:test';
import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {buildPage,materials} from '../scripts/standalone-site.ts';
import {inspectInput,runDiagnosis} from '../scripts/standalone/engine.js';
import {dailyProjection} from '../src/runtime/measurements.ts';

test('L01/L05: opening chart uses the same two-phase daily series as the first explicit synthetic example',async()=>{
  const {samples,plot}=await materials();
  assert.deepEqual(Object.keys(samples),['02','04']);
  for(const [n,raw] of Object.entries(samples)){
    const v=await inspectInput(raw);
    assert.ok(v.input.synthetic);
    const report=await runDiagnosis(v,v.inputVersion);
    if(n==='02'){
      const days=dailyProjection(report.observations).series;
      assert.deepEqual(plot,days.map(x=>[x.date,x.units_sold]));
      assert.equal(report.figures.stock.first,'2025-06-01');
      assert.equal(days[7]?.stock_on_hand,96);assert.equal(days[7]?.units_sold,59);
      assert.equal(days[11]?.stock_on_hand,0);assert.equal(report.verification.initialCause,'traffic_decline');
    }else assert.equal(report.outcome,'uncertain');
  }
});
test('L01/L09/L14: a portable page contains only trusted assets with no network, storage or runtime compilation',async()=>{
  const html=await buildPage();
  assert.equal(hash('sha256',html),hash('sha256',await readFile('offline/diagnose.html')));
  assert.ok(Buffer.byteLength(html)<760_000);
  assert.match(html,/connect-src 'none'/);assert.match(html,/worker-src blob:/);
  assert.doesNotMatch(html,/unsafe-eval|unsafe-inline|<script [^>]*src=|<link [^>]*href=|<img |onload=|onclick=|\.innerHTML\s*=|\beval\s*\(|\bfetch\s*\(|localStorage|sessionStorage|indexedDB|\/api\/|127\.0\.0\.1|console\.(log|error|info|debug)|@import|\bimport\(/i);
  for(const tag of ['style','script']){
    const raw=html.split('<'+tag+'>');
    assert.equal(raw.length,2);const v=raw[1]!.split('</'+tag+'>')[0]!;
    assert.ok(html.includes(tag+"-src 'sha256-"+hash('sha256',v,'base64')+"'"));
  }
});
