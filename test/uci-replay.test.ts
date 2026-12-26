import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { diagnoseWithTools } from '../src/agent/diagnose.ts';
import { createJsonReadOnlyTools, validateBusinessDataset } from '../src/data/json-tools.ts';
import { createAppRequestHandler } from '../src/server.ts';

const dir = fileURLToPath(new URL('../data/uci-replay/', import.meta.url));
const script = fileURLToPath(new URL('../scripts/prepare-uci.py', import.meta.url));
const python = spawnSync('python3', ['--version']);

// This workbook is generated entirely in memory. It contains no UCI transactions.
test('nested XLSX extractor filters invalid lines, sums each day and never selects on later volume',
  { skip: python.error ? 'Python 3 needed only for the optional raw-data rebuild' : false }, () => {
  const run = spawnSync('python3', ['-c', String.raw`
from datetime import date
from io import BytesIO
from zipfile import ZipFile, ZIP_DEFLATED
import json, runpy, sys
prepare = runpy.run_path(sys.argv[1])
def zipped(files):
    buf = BytesIO()
    with ZipFile(buf, 'w', ZIP_DEFLATED) as bundle:
        for name, value in files.items():
            bundle.writestr(name, value)
    return buf.getvalue()
ns='xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
strings=['InvoiceNo','StockCode','Description','Quantity','InvoiceDate','UnitPrice','CustomerID','Country',
         '10001a','c654321','C654322','POST','description-do-not-copy']
shared='<sst '+ns+'>'+''.join('<si><t>'+v+'</t></si>' for v in strings)+'</sst>'
def cell(col, n, v):
    attr=' t="s"' if isinstance(v,str) else ''
    return f'<c r="{col}{n}"{attr}><v>{v}</v></c>'
rows=[]
def append(values):
    n=len(rows)+1
    rows.append(f'<row r="{n}">'+''.join(cell(col,n,v) for col,v in zip('ABCDEFGH',values))+'</row>')
append(list(map(str,range(8))))
start=(date(2011,9,5)-date(1899,12,30)).days
def add(day=0, sku='8', units=2, price=15.1234, doc=765432):
    append([doc,sku,'12',units,start+day+0.7,price,98765,'7'])
for day in range(14):
    add(day)
    add(day,20002)
    if day<13: add(day,30003)
add(units=3)
add(28,30003,99999)
add(28,20002,9000)
add(55,20002,1)
add(-1)
add(56)
add(doc='9')
add(doc='10')
add(doc=111)
add(sku='11')
add(price=0)
add(price=-1)
add(units=0)
add(units=-1)
add(units=1.5)
sheet='<worksheet '+ns+'><sheetData>'+''.join(rows)+'</sheetData></worksheet>'
book=zipped({'xl/sharedStrings.xml':shared, 'xl/worksheets/sheet1.xml':sheet,
             'xl/workbook.xml':'<workbook '+ns+'><workbookPr/></workbook>'})
csv, stats = prepare['aggregate'](zipped({'Online Retail.xlsx':book}))
print(json.dumps({'csv':csv.decode(), 'stats':stats}))
`, script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stdout + run.stderr, /765432|65432[12]|98765|description-do-not-copy|15\.1234/);
  const { csv, stats } = JSON.parse(run.stdout);
  assert.deepEqual(stats.selectedSkus, ['10001a', '20002']);
  assert.deepEqual(stats.excludedRows, {
    invalidDate: 0, outsideWindows: 2, cancelled: 2, invalidDocument: 1, invalidSku: 1,
    invalidPrice: 2, invalidUnits: 3,
  });
  assert.match(csv, /^skuId,observedDate,units_sold\n10001a,2011-09-05,5\n/);
  assert.match(csv, /20002,2011-10-30,1\n$/);
  assert.doesNotMatch(csv, /30003|,0\n/);
  assert.equal(csv.trim().split('\n').length, 31);
});

test('derived input verifies file digest and rejects ambiguous SKU-day keys even after a rehash', async t => {
  const { loadAggregates } = await import('../eval/uci-replay.ts');
  const temp = await mkdtemp(join(tmpdir(), 'uci-day-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  const raw = await readFile(join(dir, 'daily.csv'), 'utf8');
  const mutated = raw + raw.split('\n')[1] + '\n';
  await writeFile(join(temp, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(join(temp, 'daily.csv'), mutated);
  await assert.rejects(loadAggregates(temp), /digest/i);
  manifest.dailySha256 = createHash('sha256').update(mutated).digest('hex');
  await writeFile(join(temp, 'manifest.json'), JSON.stringify(manifest));
  await assert.rejects(loadAggregates(temp), /duplicate/i);
});

test('historical replay measures observed days only and never makes a strong causal assertion', async () => {
  const { replayUci } = await import('../eval/uci-replay.ts');
  const { result, example } = await replayUci();
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.stats.rowsRead, 541909);
  assert.equal(manifest.stats.rowsRead, manifest.stats.qualifyingRows +
    Object.values<number>(manifest.stats.excludedRows).reduce((a,b) => a+b, 0));
  assert.equal(result.synthetic, false);
  assert.equal(result.hasCauseLabels, false);
  assert.equal(result.caseCount, 60);
  assert.deepEqual(result.cases.map(c => c.skuId), manifest.stats.selectedSkus);
  assert.equal(result.observedSkuDays + result.missingSkuDays, 56 * result.caseCount);
  assert.ok(result.missingSkuDays > 0);
  const m = result.metrics;
  assert.equal(m.comparable + m.insufficientCoverage, result.caseCount);
  assert.equal(m.thresholdReached + m.belowThreshold, m.comparable);
  assert.equal(m.unsupportedAssertions, 0);
  assert.equal(m.withheld, result.caseCount);
  assert.equal(m.mismatches, 0);
  assert.ok(m.thresholdReached > 0 && m.belowThreshold > 0);
  for (const c of result.cases) {
    assert.equal(c.status, 'insufficient');
    assert.equal(c.evidenceCount, 0);
    assert.deepEqual(c.issues, []);
    assert.ok(c.baselineDays >= 14);
    assert.deepEqual(c.queriedMetrics.slice(0, 2), ['units_sold','visitors']);
    if (c.anomalyDays < 14) assert.equal(c.changeRatio, null);
  }
  assert.equal(example.diagnosisCase.skuId, result.cases.find(c => c.screen === 'threshold_reached')?.skuId);
  assert.equal(example.observations.length, 56);
  assert.equal(example.synthetic, false);
  assert.match(example.provenance!, /10\.24432\/C5BW33/);
  for (const o of example.observations) {
    assert.equal(o.metric, 'units_sold');
    assert.equal(o.fetchedAt, manifest.aggregatedAt);
    if (o.status === 'missing') {
      assert.equal(o.value, null);
      assert.equal(o.sourceUpdatedAt, null);
    } else {
      assert.ok(o.value! > 0);
      assert.equal(o.sourceUpdatedAt, manifest.aggregatedAt);
    }
  }
});

test('masking observed days tests both sides of the 14-day gate without adding cases to the public replay', async () => {
  for (const limit of [13, 14]) {
    const input = validateBusinessDataset(JSON.parse(await readFile(join(dir, 'example.json'), 'utf8')));
    let seen = 0;
    input.observations = input.observations.map(row =>
      row.observedDate >= input.diagnosisCase.anomalyWindow.start && row.status === 'ok' && ++seen > limit
        ? { ...row, status: 'missing', value: null, sourceUpdatedAt: null } : row);
    const report = await diagnoseWithTools(input.diagnosisCase, createJsonReadOnlyTools(input),
      { synthetic: true, provenance: 'test-only-masked-coverage' });
    assert.equal(report.verification.status, 'insufficient');
    assert.equal(report.salesSummary.anomalyDays, limit);
    assert.equal(report.salesSummary.changeRatio === null, limit === 13);
    assert.equal(report.salesSummary.gap, limit === 13 ? 'missing_units' : null);
  }
});

test('published aggregate example passes workbench preflight and asynchronous diagnosis without a network server', async t => {
  const dataset = validateBusinessDataset(JSON.parse(await readFile(join(dir, 'example.json'), 'utf8')));
  const handler = createAppRequestHandler();
  t.after(() => handler.stop());
  async function request(url: string, expectedStatus: number, post = true) {
    const stream = Readable.from(post ? [JSON.stringify(dataset)] : []);
    const req = Object.assign(stream, { url, method: post ? 'POST' : 'GET',
      headers: { host:'127.0.0.1:4173', 'content-type':'application/json' } }) as unknown as IncomingMessage;
    let status = 0, body = '';
    await handler(req, {
      writeHead(code: number) { status = code; return this; },
      end(chunk: Buffer|string) { body = String(chunk); },
    } as unknown as ServerResponse);
    assert.equal(status, expectedStatus, body.slice(0,120));
    return JSON.parse(body);
  }
  const preflight = await request('/api/datasets/validate', 200);
  assert.equal(preflight.valid, true);
  assert.equal(preflight.observationCount, 56);
  assert.equal(preflight.conflicts.count, 0);
  const receipt = await request('/api/runs', 202);
  for (let i = 0; i < 100; i++) {
    const job = await request(receipt.statusUrl, 200, false);
    if (job.status === 'completed') {
      assert.equal(job.report.sourceDeclaration.authenticated, false);
      assert.equal(job.report.synthetic, false);
      assert.equal(job.report.verification.status, 'insufficient');
      assert.ok(job.report.salesSummary.changeRatio <= -0.1);
      assert.deepEqual(job.dashboard.run.salesSummary, job.report.salesSummary);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('Historical report never completed');
});
