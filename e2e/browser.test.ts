import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createAppServer } from '../src/server.ts';
import type { DiagnosisReport } from '../src/agent/diagnose.ts';

const server = createAppServer();
let browser: Browser;
let url: string;

before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  browser = await chromium.launch();
});

after(async () => {
  try {
    await browser?.close();
  } finally {
    if (server.listening) await new Promise<void>((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve()));
  }
});

async function fillCsvForm(page: Page) {
  await page.locator('[data-view="workbench"]').click();
  for (const [id, value] of Object.entries({
    'csv-store-id': 'store-browser-test', 'csv-sku-id': 'sku-browser-test',
    'csv-baseline-start': '2026-09-01', 'csv-baseline-end': '2026-09-07',
    'csv-anomaly-start': '2026-09-08', 'csv-anomaly-end': '2026-09-14',
    'csv-source': 'browser-test-export', 'csv-source-updated-at': '2026-09-14T22:00',
    'csv-exported-at': '2026-09-14T23:00',
  })) {
    await page.locator('#' + id).fill(value);
  }
  await page.locator('#csv-synthetic').selectOption('true');
  const rows = Array.from({ length: 14 }, (_, i) => {
    const date = '2026-09-' + String(i + 1).padStart(2, '0');
    return [date, ...(i < 7 ? [30, 25, 250, 100, 80, 0] : [4, 4, 250, 0, 80, 0])].join(',');
  });
  const csv = ['date,units_sold,paid_orders,visitors,stock_on_hand,price,promotion_active', ...rows].join('\n');
  await page.locator('#csv-file').setInputFiles({
    name: 'shop.csv', mimeType: 'text/csv', buffer: Buffer.from(csv),
  });
}

async function download(page: Page, selector: string) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator(selector).click()]);
  assert.equal(await file.failure(), null);
  return readFile(await file.path(), 'utf8');
}

test('US-01: correct overlapping windows in place and enable diagnosis after a new preflight', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(url);
  await fillCsvForm(page);
  await page.locator('#csv-anomaly-start').fill('2026-09-07');
  await page.locator('#csv-submit').click();
  await page.locator('#csv-status.error').waitFor();
  assert.match(await page.locator('#csv-status').innerText(), /对照期|异常期/);
  assert.equal(await page.locator('#run-button').isDisabled(), true);
  assert.equal(await page.locator('#result-overview').isVisible(), false);
  await page.locator('#csv-anomaly-start').fill('2026-09-08');
  await page.locator('#csv-submit').click();
  await page.locator('#validation-summary.success').waitFor();
  assert.equal(await page.locator('#run-button').isEnabled(), true);
});

test('US-01 to US-04: CSV to a downloaded diagnosis, answer and original cited observations', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await fillCsvForm(page);
  await page.locator('#csv-submit').click();
  await page.locator('#validation-summary.success').waitFor();
  assert.equal(await page.locator('#validation-metrics tbody tr').count(), 6);
  await page.locator('#run-button').click();
  await page.locator('#result-overview').waitFor();
  assert.equal(await page.locator('#scope-sku').innerText(), 'sku-browser-test');
  assert.match(await page.locator('#verification-summary').innerText(), /证据支持/);
  const report: DiagnosisReport = JSON.parse(await download(page, '#report-link'));
  assert.equal(report.diagnosisCase.skuId, 'sku-browser-test');
  assert.equal(report.ranking[0]?.cause, 'stockout');
  assert.deepEqual(report.queriedMetrics.slice(0, 2).toSorted(), ['units_sold', 'visitors']);
  await page.locator('[data-view="assistant"]').click();
  await page.locator('#assistant-input').fill('主要证据有哪些？');
  await page.locator('#assistant-send').click();
  await page.locator('.assistant-references').waitFor();
  const citation = page.locator('.assistant-references a').first();
  assert.ok(await citation.count(), 'The answer should link to the cited evidence');
  const id = await citation.innerText();
  const evidence = report.evidence.find(item => item.evidenceId === id);
  assert.ok(evidence && evidence.observationIds.length);
  await citation.click();
  const detail = page.locator('#evidence-list details[open]').filter({ hasText: id });
  await detail.waitFor();
  await detail.locator('tbody tr').first().waitFor();
  const rows = detail.locator('tbody tr');
  assert.equal(await rows.count(), evidence.observationIds.length);
  for (const observationId of evidence.observationIds) {
    const raw = report.observations.find(item => item.observationId === observationId);
    assert.ok(raw);
    const cells = rows.filter({ hasText: observationId }).locator('td');
    assert.equal(await cells.nth(0).innerText(), raw.observedDate);
    assert.equal(await cells.nth(2).innerText(), String(raw.value));
    assert.equal(await cells.nth(4).innerText(), raw.source);
  }
  // A report reference should keep pointing to the same run after a later diagnosis.
  const savedReference = page.url();
  await fillCsvForm(page);
  await page.locator('#csv-sku-id').fill('sku-later');
  await page.locator('#csv-submit').click();
  await page.locator('#validation-summary.success').filter({ hasText: 'sku-later' }).waitFor();
  await page.locator('#run-button').click();
  await page.locator('#scope-sku').filter({ hasText: 'sku-later' }).waitFor();
  await page.goto(savedReference);
  await page.locator('#result-overview').waitFor();
  assert.equal(await page.locator('#scope-sku').innerText(), 'sku-browser-test');
  await detail.waitFor();
  assert.deepEqual(errors, []);
});

test('US-05: review five modules and download the evaluated cases from the experiments page', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(url);
  await page.locator('[data-view="experiments"]').click();
  await page.locator('#case-export').waitFor();
  const modules = await page.locator('#module-rows tr').allInnerTexts();
  assert.equal(modules.length, 5);
  for (const [index, name] of ['Yan Zhuo', 'Yan Han', 'Zheng Sitian', 'Li Yiheng', 'Li Zhen'].entries()) {
    assert.ok(modules[index].includes(name), name);
  }
  const csv = await download(page, '#case-export');
  assert.match(csv, /^caseId,skuId,scenario,/);
  assert.equal(csv.trim().split('\n').length - 1, await page.locator('#case-rows tr').count());
});
