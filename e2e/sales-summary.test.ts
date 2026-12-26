import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { chromium } from 'playwright-core';
import type { BusinessDataset } from '../src/data/json-tools.ts';
import { createAppServer } from '../src/server.ts';

test('archived daily snapshot never appears as a verified sales decline in the workbench or chat', async t => {
  const inputs = new URL('../data/mock-v1/files/evaluation/commerce.inputs.json', import.meta.url);
  const datasets: BusinessDataset[] = JSON.parse(await readFile(inputs, 'utf8'));
  const sample = datasets.find(item => item.diagnosisCase.caseId === 'c-0d41a4a9533843ee');
  assert.ok(sample);
  const server = createAppServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto('http://127.0.0.1:' + (server.address() as AddressInfo).port + '/#workbench');
  await page.locator('#dataset-file:enabled').setInputFiles({
    name: 'archived.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(sample)),
  });
  await page.locator('#run-button:enabled').click();
  await page.locator('#result-overview').waitFor();
  const card = page.locator('#kpi-grid .kpi-card').first();
  assert.equal(await card.locator('.kpi-value').innerText(), '—');
  assert.match(await card.innerText(), /过期/);
  assert.match(await page.locator('#validation-summary').innerText(), /过期/);
  assert.match(await page.locator('#validation-metrics tbody tr').first().innerText(), /0 \/ 14/);
  assert.equal(await page.locator('#trend-chart .chart-point').count(), 0);
  assert.match(await page.locator('#verification-summary').innerText(), /过期/);
  await page.locator('[data-view="assistant"]').click();
  await page.locator('#assistant-input').fill('销量下降了多少？');
  await page.locator('#assistant-send').click();
  const reply = page.locator('.assistant-message.is-assistant p').filter({ hasText: /过期|早于/ }).last();
  assert.doesNotMatch(await reply.innerText(), /%/);
});
