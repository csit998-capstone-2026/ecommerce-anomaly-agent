import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createAppServer } from '../src/server.ts';
import { sourceSnapshot } from '../eval/source-snapshot.ts';

const server = createAppServer();
let url: string;
const scores = JSON.parse(await readFile(new URL('../eval/results/mock-v1.json', import.meta.url), 'utf8'));
const manifest = JSON.parse(await readFile(new URL('../data/mock-v1/files/manifest.json', import.meta.url), 'utf8'));

before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
});

after(async () => {
  if (server.listening) await new Promise<void>((resolve, reject) =>
    server.close(error => error ? reject(error) : resolve()));
});

test('US-05: mock-v1 exposes paired aggregates with provenance but no case or upload details', async () => {
  const response = await fetch(url + '/api/evaluations/mock-v1');
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.synthetic, true);
  assert.equal(data.split, 'evaluation');
  assert.deepEqual(data.counts, manifest.counts);
  assert.equal(data.manifestSha256, scores.manifestSha256);
  assert.equal(data.sourceSha256, scores.environment.sourceSha256);
  assert.equal(data.sourceCurrent, scores.environment.sourceSha256 === (await sourceSnapshot()).sourceSha256);
  assert.equal(data.scheduler.full.totalExecutions, scores.mechanisms.scheduler.full.totalExecutions);
  assert.equal(data.budget.fifoSummary.retainedFacts, scores.mechanisms.budget.fifoSummary.retainedFacts);
  assert.equal(data.policy.full.correct, scores.mechanisms.policy.full.correct);
  assert.deepEqual(data.module4, scores.commerce.module4);
  assert.deepEqual(data.module5, scores.commerce.module5);
  assert.equal(data.missedSupported, scores.commerce.cases.filter(
    row => row.label.decisionSupported && row.verification.full.abstained).length);
  assert.equal(data.ablations.withoutTemporal.mixedHits, scores.rankingAblations.withoutTemporal.mixedHits);
  assert.doesNotMatch(JSON.stringify(data), /"cases"|"caseId"|"observations"|"sourceFiles"/);
  assert.equal((await fetch(url + '/api/evaluations/mock-v1', { method: 'POST' })).status, 405);
});

test('US-05: explore five fixed comparisons and their limits separately from regression scores', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(4500);
  await page.goto(url + '/#experiments');
  const board = page.locator('#mock-comparison');
  const buttons = board.locator('[data-mock-module]');
  await buttons.first().waitFor();
  assert.equal(await buttons.count(), 5);
  const allText = await board.innerText();
  assert.match(allText, /324/);
  assert.match(allText, /开发.*108/);
  assert.match(allText, /共用.*72/);
  assert.match(allText, /合成/);
  assert.match(await buttons.nth(0).innerText(), /819.*663/s);
  assert.match(await buttons.nth(1).innerText(), /119\s*\/\s*204.*143\s*\/\s*204/s);
  assert.match(await buttons.nth(2).innerText(), /55\s*\/\s*108.*108\s*\/\s*108/s);
  assert.match(await buttons.nth(3).innerText(), /36\s*\/\s*48.*48\s*\/\s*48/s);
  const {queries, correct} = scores.commerce.module5;
  const fifthRow = await buttons.nth(4).innerText();
  assert.match(fifthRow,new RegExp(queries.baseline + '.*' + queries.full, 's'));
  const detail = page.locator('#mock-detail');
  assert.match(await detail.innerText(), /局部修复/);
  await buttons.nth(1).press('Enter');
  assert.match(await detail.innerText(), /160/);
  await buttons.nth(2).click();
  assert.match(await detail.innerText(), /误执行/);
  await buttons.nth(3).click();
  assert.match(await detail.innerText(), /20\s*\/\s*24.*24\s*\/\s*24/s);
  await buttons.nth(4).click();
  assert.ok((await detail.innerText()).includes(correct.full + '/' + correct.denominator));
  assert.match(await detail.innerText(), /保留判断/);
  const missed = scores.commerce.cases.filter(row=>row.label.decisionSupported && row.verification.full.abstained).length;
  assert.ok((await detail.innerText()).includes(missed + ' 例按标签可归因'));
  assert.equal(await buttons.nth(4).getAttribute('aria-pressed'), 'true');
  await page.setViewportSize({ width: 380, height: 800 });
  assert.ok(await board.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.route('**/api/evaluations/mock-v1', route => route.fulfill({ status: 503, json: {} }));
  await page.reload();
  await board.getByText(/npm run mock:score/).waitFor();
  assert.equal(await buttons.count(), 0);
  await page.locator('#case-export').waitFor();
  assert.equal(await page.locator('#module-rows tr').count(), 5);
});
