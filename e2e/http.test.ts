import assert from 'node:assert/strict';
import { beforeRead } from './monitor-reads.ts';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { diagnoseWithTools, type DiagnosisReport } from '../src/agent/diagnose.ts';
import { createAppRequestHandler, type RunStoreOptions } from '../src/server.ts';
import type { BusinessDataset } from '../src/data/json-tools.ts';
import type { Metric } from '../src/domain/contracts.ts';

// Each test runs the same HTTP handler, job queue, JSON adapter and report
// download as the workbench. Controlled failures are injected at the data source.
async function openService(t: TestContext, options: RunStoreOptions = {}) {
  const handler = createAppRequestHandler(options);
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  t.after(async () => {
    handler.stop();
    await new Promise<void>((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve()));
  });
  return {
    async example(): Promise<BusinessDataset> {
      const res = await fetch(base + '/api/datasets/example');
      assert.equal(res.status, 200);
      return res.json();
    },
    async post(path: string, body: unknown, status = 200) {
      const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body) });
      assert.equal(res.status, status);
      return res.json();
    },
    async report(statusUrl: string): Promise<DiagnosisReport> {
      const limit = Date.now() + 6000;
      while (Date.now() < limit) {
        const res = await fetch(base + statusUrl);
        assert.equal(res.status, 200);
        const task = await res.json();
        assert.notEqual(task.status, 'failed', task.error);
        if (task.status === 'completed') {
          const download = await fetch(base + statusUrl + '/report');
          assert.equal(download.status, 200);
          assert.match(download.headers.get('content-disposition') ?? '', /attachment/);
          return download.json();
        }
        await delay(10);
      }
      throw new Error('Diagnosis task did not complete');
    },
  };
}

test('a server-selected local text counter applies to sync and async input and cannot be set by uploads', async t => {
  const service = await openService(t, {contextTokenCounter: () => 29});
  const input = {...await service.example(), contextTokenCounter:'untrusted'};
  const sync = await service.post('/api/diagnose-dataset',input);
  const receipt = await service.post('/api/runs',input,202);
  const report = await service.report(receipt.statusUrl);
  assert.equal(report.tokenAccounting,'provided-counter');
  assert.ok(report.context.items.length>0);
  assert.equal(report.context.estimatedTokens,report.context.items.length*29);
  assert.deepEqual(sync.report.context,report.context);
  assert.equal(sync.dashboard.tokenAccounting,report.tokenAccounting);
});

test('download shows local repair, blocked follow-up and bounded context, chat retains the verdict', async t => {
  const reads: Metric[] = [];
  const service = await openService(t, { diagnose: (diagnosisCase, tools, options) =>
    diagnoseWithTools(diagnosisCase, {
      ...beforeRead(tools,metric=>{
        reads.push(metric);
        if (metric === 'units_sold' && reads.filter(item => item === metric).length === 1) {
          throw new Error('source temporarily unavailable');
        }
      }),
      queryPolicy: metric => ({ businessRisk: metric === 'stock_on_hand' ? 0.9 : 0, prerequisiteMet: true }),
    }, { ...options, contextWindowTokens: 100, reservedContextTokens: 100 }) });
  const data = await service.example();
  const receipt = await service.post('/api/runs', data, 202);
  const report = await service.report(receipt.statusUrl);
  assert.deepEqual(report.trace.find(event => event.kind === 'repair')?.preservedTaskIds, ['traffic']);
  assert.equal(reads.filter(metric => metric === 'visitors').length, 1);
  assert.ok(report.trace.some(event=>event.metric==='units_sold'&&event.route?.fallback&&event.route.kind==='scan'));
  assert.ok(report.trace.some(event => event.metric === 'stock_on_hand' && event.decision === 'request_approval'));
  assert.ok(!reads.includes('stock_on_hand'));
  assert.equal(report.verification.status, 'insufficient');
  assert.equal(report.trace.at(-2)?.kind, 'context');
  const reply = await service.post('/api/assistant/messages', { runId: receipt.runId, message: '有哪些证据？' });
  assert.deepEqual(reply.referenceIds, []);
});

test('conflicting sales survive upload, preflight, recheck and report download as an unresolved gap', async t => {
  const service = await openService(t);
  const dataset = await service.example();
  const conflictingRows = dataset.observations.filter(row => row.metric === 'units_sold' &&
    row.observedDate >= dataset.diagnosisCase.anomalyWindow.start).map(row => ({
      ...row, observationId: row.observationId + '-B', source: 'other-export', value: 90,
    }));
  dataset.observations.push(...conflictingRows);
  const validation = await service.post('/api/datasets/validate', dataset);
  assert.equal(validation.conflicts.byMetric.units_sold, conflictingRows.length);
  const receipt = await service.post('/api/runs', dataset, 202);
  const report = await service.report(receipt.statusUrl);
  assert.equal(report.queriedMetrics.filter(metric => metric === 'units_sold').length, 2);
  assert.equal(report.verification.status, 'insufficient');
  assert.match(report.verification.reason, /冲突/);
  assert.doesNotMatch(report.verification.reason, /未达到异常判断阈值/);
  const gaps = await service.post('/api/assistant/messages', { runId: receipt.runId, message: '数据缺口是什么？' });
  assert.match(gaps.answer, /销量.*冲突|冲突.*销量/);
  assert.deepEqual(gaps.referenceIds, []);
  assert.ok(conflictingRows.every(row => report.observations.some(item => item.observationId === row.observationId)));
});
