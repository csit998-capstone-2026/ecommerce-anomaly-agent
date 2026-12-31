import test from 'node:test';
import assert from 'node:assert/strict';
import {create,modules,StoreData} from '../../store.mjs';

test('M3 receives only completed SKUs and re-packs with the new receipt',() => {
  const calls = [];
  const engine = create({m3:{pack(input) {
    calls.push(input);
    return modules.m3.pack(input);
  }}});
  const report = engine.run(StoreData.demo());
  assert.deepEqual(calls.map(c => c.receipts.length),[0,1]);
  assert.deepEqual(calls[0].records.map(r => r.id),report.flagged.map(r => r.id));
  assert.ok(calls[0].records.every(r => r.live.every(d => !('change' in d))));
  assert.equal(calls[1].receipts[0].date,'2026-06-10');
  assert.equal(calls[1].receipts[0].id,'rule/1');
  assert.equal(calls[1].receipts[0].source.skuId,'SKU-1001');
});

test('Removing M3 text references removes M4 text weight without losing numeric facts',() => {
  const engine = create({m3:{pack(input) {
    const packet = modules.m3.pack(input);
    packet.kept = packet.kept.filter(e => !e.text);
    packet.used = packet.kept.reduce((n,e) => n+Array.from(e.body).length+1,0);
    packet.condensed = packet.kept.filter(e => e.body !== e.full).length;
    return packet;
  }}});
  const report = engine.run(StoreData.demo());
  assert.deepEqual([report.loss,report.review.ranked.length],[3000,4]);
  assert.ok(report.review.ranked.every(r => !r.weight && !r.text.length));
});

test('M3 cannot overrun the character budget, invent an excerpt or change the receipt',() => {
  for (const corrupt of [
    p => p.used++,
    p => { p.kept.find(x => x.text).text.note='没有这条原文'; },
    p => p.kept.push(p.kept[0]),
    p => { p.receipts = []; },
  ]) {
    const engine = create({m3:{pack(input) {
      const packet = modules.m3.pack(input);
      corrupt(packet);
      return packet;
    }}});
    assert.throws(() => engine.run(StoreData.demo()),/M3/);
  }
});
