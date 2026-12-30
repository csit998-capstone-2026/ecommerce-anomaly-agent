/** Run with Node 24. Only the --model option allows network access. */
import { diagnoseFixture } from '../../src/agent/diagnose.ts';
import { makeFixture } from '../../src/data/fixtures.ts';
import { verifyConclusion } from '../../src/algorithms/verification.ts';
import { createTextExtractor, rankHybridCauses, type TextExtractor, type TextRecord } from './index.ts';

const replay: TextExtractor = async rows => ({
  events: rows.map(row => ({
    recordId: row.recordId, eventDay: row.observedDate, quote: row.text,
    status: row.recordId === 'plan' ? 'planned' : 'executed',
    cause: row.recordId === 'stock' ? 'stockout' : 'price_or_promotion_change',
    polarity: 'supports',
  })),
});

export async function demo(extract: TextExtractor = replay) {
  // Use only observations accepted by the real tool gate and follow-up loop.
  const report = await diagnoseFixture(makeFixture('price_or_promotion_change', 0));
  const { diagnosisCase, observations, queriedMetrics } = report;
  const { caseId, storeId, skuId, anomalyWindow } = diagnosisCase;
  const record = (recordId: string, source: string, text: string): TextRecord => ({
    caseId, storeId, skuId, observedDate: anomalyWindow.start, recordId, source, text,
  });
  const records = [
    record('offer', 'campaign log', '今日已结束该商品的限时折扣。'),
    record('stock', 'customer support', '该商品今日已缺货。'),
    record('plan', 'operations', '计划明天提高售价，尚未执行。'),
  ];
  const packet = await rankHybridCauses({ diagnosisCase, observations, records }, {
    extract,
    reviews: [{ cause: 'price_or_promotion_change', numeric: 0, text: 1, target: 1 }],
  });
  const { evidence, ranking, hybrid } = packet;
  const verification = verifyConclusion(diagnosisCase, observations, evidence, ranking, queriedMetrics);
  return { synthetic: true, queriedMetrics, verification, ...packet };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== '--model')) throw Error('Usage: node scripts/m4/demo.ts [--model]');
  const model = args.length ? createTextExtractor({
    baseURL: process.env.M4_BASE_URL ?? '', model: process.env.M4_MODEL ?? '', apiKey: process.env.M4_API_KEY,
  }) : undefined;
  console.log(JSON.stringify({ mode: model ? 'model' : 'offline replay', ...await demo(model) }, null, 2));
}
