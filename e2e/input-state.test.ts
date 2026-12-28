import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { after, before, test, type TestContext } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createAppServer } from '../src/server.ts';

let browser: Browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function openWorkbench(t: TestContext) {
  const server = createAppServer({ maxRecords: 2 });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  t.after(async () => {
    await page.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  page.setDefaultTimeout(8000);
  await page.goto(base + '/#workbench');
  await page.locator('#dataset-file:enabled').waitFor({ state: 'attached' });
  return { page, base };
}

function uploadCsv(page: Page, name: string, quantity: number) {
  const csv = [
    'date,units_sold,paid_orders,visitors,stock_on_hand,price,promotion_active',
    '2026-09-01,30,20,200,50,99,0',
    '2026-09-02,' + quantity + ',1,20,12,99,0',
  ].join('\n');
  return page.locator('#csv-file').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(csv) });
}

async function fillCsv(page: Page) {
  for (const [field, value] of Object.entries({
    'store-id': 'shop', 'sku-id': 'sku-A',
    'baseline-start': '2026-09-01', 'baseline-end': '2026-09-01',
    'anomaly-start': '2026-09-02', 'anomaly-end': '2026-09-02',
    'source': 'test-export', 'source-updated-at': '2026-09-03T10:00', 'exported-at': '2026-09-03T11:00',
  })) await page.locator('#csv-' + field).fill(value);
  await page.selectOption('#csv-synthetic', 'true');
  await uploadCsv(page, 'before.csv', 4);
}

async function loadCsv(page: Page) {
  await page.click('#csv-submit');
  await page.locator('#run-button:enabled').waitFor();
}

async function runSample(page: Page, id: string) {
  await page.selectOption('#demo-sample', id);
  const accepted = page.waitForResponse(r => r.url().endsWith('/api/runs') && r.status() === 202);
  await page.click('#demo-run');
  const { runId } = await (await accepted).json();
  await page.locator('#report-link[href="/api/runs/' + runId + '/report"]').waitFor();
  await page.locator('#run-history [data-run-id="' + runId + '"]').waitFor();
  return runId as string;
}

test('CSV edits invalidate the approved snapshot until the form is reloaded', async t => {
  const { page, base } = await openWorkbench(t);
  await fillCsv(page);
  await loadCsv(page);
  for (const change of [
    () => page.fill('#csv-sku-id', 'sku-B'),
    () => page.selectOption('#csv-synthetic', ''),
    () => uploadCsv(page, 'after.csv', 2),
  ]) {
    await change();
    assert.equal(await page.isDisabled('#run-button'), true);
    assert.equal(await page.isDisabled('#validate-button'), true);
    assert.match(await page.innerText('#csv-status'), /重新.*载入/);
    assert.equal(await page.locator('#validation-metrics tr').count(), 0);
    await loadCsv(page);
  }
  await page.click('#run-button');
  await page.locator('#report-link').waitFor();
  const report = await (await fetch(base + await page.getAttribute('#report-link', 'href'))).json();
  assert.equal(report.diagnosisCase.skuId, 'sku-B');
  assert.equal(report.sourceDeclaration.synthetic, null);
  assert.equal(report.salesSummary.anomalyDailyAverage, 2);
  await page.fill('#csv-source', 'changed');
  assert.equal(await page.isVisible('#result-overview'), false);
  assert.equal(await page.isVisible('#report-link'), false);
  assert.equal(await page.isDisabled('#run-button'), true);
});

test('a late CSV preflight cannot re-enable an edited snapshot', async t => {
  const { page } = await openWorkbench(t);
  await fillCsv(page);
  const gate = Promise.withResolvers<void>();
  await page.route('**/api/datasets/validate', async route => {
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  const requested = page.waitForRequest('**/api/datasets/validate');
  await page.click('#csv-submit');
  await requested;
  await page.fill('#csv-exported-at', '2026-09-03T12:00');
  const completed = page.waitForResponse('**/api/datasets/validate');
  gate.resolve();
  await (await completed).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.equal(await page.isDisabled('#run-button'), true);
  assert.doesNotMatch(await page.innerText('#validation-summary'), /预检通过/);
  await loadCsv(page);
  assert.match(await page.innerText('#validation-summary'), /预检通过/);
});

test('a failed history switch clears the prior result and retry binds the requested report', async t => {
  const { page } = await openWorkbench(t);
  const first = await runSample(page, '02');
  const second = await runSample(page, '04');
  await page.route('**/api/runs/' + first, route => route.abort('failed'), { times: 1 });
  await page.locator('[data-run-id="' + first + '"]').click();
  await page.locator('#run-error').waitFor();
  assert.equal(await page.isVisible('#result-overview'), false);
  assert.equal(await page.isVisible('#report-link'), false);
  assert.ok(!(await page.textContent('#assistant-context'))?.includes(second));
  await page.click('#run-refresh');
  await page.locator('#report-link[href="/api/runs/' + first + '/report"]').waitFor();
  assert.equal(await page.innerText('#scope-sku'), 'p-6e73ee6e');
  assert.ok((await page.textContent('#assistant-context'))?.includes(first));
});

test('selecting history during a demo preflight prevents a late automatic submission', async t => {
  const { page } = await openWorkbench(t);
  const first = await runSample(page, '02');
  const gate = Promise.withResolvers<void>();
  let submissions = 0;
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().endsWith('/api/runs')) submissions++;
  });
  await page.route('**/api/datasets/validate', async route => {
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  await page.selectOption('#demo-sample', '04');
  const requested = page.waitForRequest('**/api/datasets/validate');
  await page.click('#demo-run');
  await requested;
  await page.locator('[data-run-id="' + first + '"]').click();
  const download = page.locator('#report-link[href="/api/runs/' + first + '/report"]');
  await download.waitFor();
  gate.resolve();
  await page.locator('#demo-run:enabled').waitFor();
  assert.equal(submissions, 0);
  assert.equal(await download.isVisible(), true);
  assert.equal(await page.innerText('#scope-sku'), 'p-6e73ee6e');
  assert.match(await page.innerText('#validation-summary'), /p-edd4fbfa/);
  assert.equal(await page.innerText('#run-button'), '诊断已选数据');
});

test('automatic history restore cannot interrupt an example already chosen during startup', async t => {
  const { page: firstPage, base } = await openWorkbench(t);
  await runSample(firstPage, '02');
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(8000);
  const startup = Promise.withResolvers<void>();
  const example = Promise.withResolvers<void>();
  // Startup waits for all status calls before restoring a completed run.
  await page.route('**/api/assistant/status', async route => {
    await startup.promise;
    await route.continue();
  });
  await page.route('**/api/datasets/samples/04', async route => {
    await example.promise;
    await route.continue();
  });
  await page.goto(base + '/#workbench');
  await page.selectOption('#demo-sample', '04');
  const requested = page.waitForRequest('**/api/datasets/samples/04');
  await page.click('#demo-run');
  await requested;
  startup.resolve();
  await page.locator('#dataset-file:enabled').waitFor({ state: 'attached' });
  example.resolve();
  await page.locator('#demo-run:enabled').waitFor();
  assert.match(await page.innerText('#dataset-summary'), /p-edd4fbfa/);
  await page.locator('#scope-sku').filter({ hasText: 'p-edd4fbfa' }).waitFor();
  await page.unrouteAll({ behavior: 'wait' });
});

test('an evicted history entry cannot expose the prior download or restore an unrelated report', async t => {
  const { page, base } = await openWorkbench(t);
  const first = await runSample(page, '02');
  const second = await runSample(page, '04');
  const sample = await (await fetch(base + '/api/datasets/samples/06')).json();
  const submitted = await fetch(base + '/api/runs', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(sample),
  });
  assert.equal(submitted.status, 202);
  assert.equal((await fetch(base + '/api/runs/' + first)).status, 404);
  const oldButton = page.locator('[data-run-id="' + first + '"]');
  await oldButton.click();
  await page.locator('#run-error').waitFor();
  assert.match(await page.innerText('#run-error'), /过期|失效|不存在/);
  assert.equal(await page.isVisible('#result-overview'), false);
  assert.equal(await page.getAttribute('#report-link', 'href'), null);
  assert.equal(await page.isVisible('#run-refresh'), false);
  assert.equal(await page.isEnabled('#run-button'), true);
  assert.ok(!(await page.innerText('#run-status')).includes(second));
  await oldButton.waitFor({ state: 'detached' });
  await page.locator('[data-run-id="' + second + '"]').click();
  await page.locator('#report-link[href="/api/runs/' + second + '/report"]').waitFor();
});

test('keyboard skip link moves focus into the current workspace without changing the route', async t => {
  const { page } = await openWorkbench(t);
  for (const view of ['workbench', 'experiments', 'assistant']) {
    await page.click('[data-view="' + view + '"]');
    await page.locator('#view-' + view).waitFor();
    const url = page.url();
    await page.locator('.skip-link').focus();
    await page.keyboard.press('Enter');
    assert.equal(page.url(), url);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'main');
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(() => document.activeElement?.closest('.workspace-view')?.id === 'view-' + location.hash.slice(1)));
  }
});
