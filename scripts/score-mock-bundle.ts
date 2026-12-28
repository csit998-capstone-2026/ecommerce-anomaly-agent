import { createHash, randomUUID } from 'node:crypto';
import { readFile, mkdir, rename, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rankCauses, type RankingOptions } from '../src/algorithms/ranking.ts';
import type { BusinessDataset } from '../src/data/json-tools.ts';
import { evaluateExternal } from '../eval/external.ts';
import { evaluateMockMechanisms } from '../eval/mock-mechanisms.ts';
import { sourceSnapshot } from '../eval/source-snapshot.ts';
import type { generateMechanismData } from './generate-mechanism-data.ts';

type Mechanisms = ReturnType<typeof generateMechanismData>;
const root = fileURLToPath(new URL('../',import.meta.url));
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function rankAblations(datasets: BusinessDataset[], scored: Awaited<ReturnType<typeof evaluateExternal>>) {
  const byId = new Map(datasets.map(dataset => [dataset.diagnosisCase.caseId, dataset]));
  const variants: Record<string, RankingOptions> = {
    withoutTemporal: {useTemporal:false}, withoutQuality: {useQuality:false}, withoutCounterEvidence: {useCounterEvidence:false},
  };
  return Object.fromEntries(Object.entries(variants).map(([name, options]) => {
    let singleHits = 0, singleCases = 0, mixedHits = 0, mixedTrueLabels = 0;
    const cases = [];
    for (const {caseId,label} of scored.cases) {
      if (!label.decisionSupported) continue;
      const input = byId.get(caseId)!;
      const prediction = rankCauses(input.diagnosisCase, input.observations, options).ranking.slice(0,2).map(r => r.cause);
      if (label.causes.length === 1) {
        singleCases++;
        singleHits += Number(prediction[0] === label.causes[0]);
      } else {
        mixedTrueLabels += label.causes.length;
        mixedHits += label.causes.filter(c => prediction.includes(c)).length;
      }
      cases.push({caseId, prediction});
    }
    return [name, {singleHits, singleCases, mixedHits, mixedTrueLabels, cases}];
  }));
}

async function score(dir:string, out:string) {
  const manifestBytes = await readFile(path.join(dir,'manifest.json'));
  const manifest = JSON.parse(manifestBytes.toString());
  if (manifest.version !== 'mock-v1' || manifest.synthetic !== true) throw new Error('Expected a mock-v1 synthetic manifest');
  async function checked(name:string) {
    const content = await readFile(path.join(dir,'evaluation',name+'.json'));
    if (hash(content) !== manifest.sha256['evaluation/'+name+'.json']) throw new Error('Changed evaluation file: '+name);
    return JSON.parse(content.toString());
  }
  async function cases<T extends {caseId:string; input:unknown}>(stream:string):Promise<T[]> {
    const inputs: Pick<T,'caseId'|'input'>[] = await checked(stream+'.inputs');
    const labels: Omit<T,'input'>[] = await checked(stream+'.labels');
    const byId = new Map(labels.map(l => [l.caseId,l]));
    if (byId.size !== labels.length || inputs.length !== labels.length) throw new Error('Unmatched labels: '+stream);
    return inputs.map(row => {
      const label = byId.get(row.caseId);
      if (!label) throw new Error('Missing or duplicate ID: '+row.caseId);
      byId.delete(row.caseId);
      return {...label,...row} as T;
    });
  }
  const mechanics: Mechanisms = {
    scheduler: await cases<Mechanisms['scheduler'][number]>('scheduler'),
    budget: await cases<Mechanisms['budget'][number]>('budget'),
    policy: await cases<Mechanisms['policy'][number]>('policy'),
  };
  const datasets = await checked('commerce.inputs');
  const commerce = await evaluateExternal(datasets, await checked('commerce.labels'));
  const rankingAblations = rankAblations(datasets,commerce);
  const mechanisms = await evaluateMockMechanisms(mechanics);
  const result = {datasetVersion:manifest.version,seed:manifest.seed,split:'evaluation',synthetic:true,
    labelSource:manifest.labelSource,manifestSha256:hash(manifestBytes),counts:manifest.counts.evaluation,
    environment:{node:process.version,scoringScriptSha256:hash(await readFile(fileURLToPath(import.meta.url))),...await sourceSnapshot()},
    mechanisms,commerce,rankingAblations};
  await mkdir(path.dirname(out),{recursive:true});
  const temp = out+'.'+randomUUID()+'.tmp';
  try {
    await writeFile(temp,JSON.stringify(result,null,2)+'\n');
    await rename(temp,out);
  } finally {
    await rm(temp,{force:true});
  }
  console.log('Scored frozen evaluation cases: '+JSON.stringify(result.counts)+' → '+out);
}

try {
  const [folder, output, ...extra] = process.argv.slice(2);
  if (extra.length || Boolean(folder) !== Boolean(output)) throw new Error('Usage: node scripts/score-mock-bundle.ts [data-directory output.json]');
  const dir = path.resolve(folder ?? path.join(root,'data/mock-v1/files'));
  const out = path.resolve(output ?? path.join(root,'eval/results/mock-v1.json'));
  if (out === dir || out.startsWith(dir+path.sep)) throw new Error('Choose a score output outside the frozen input directory');
  await score(dir,out);
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error))+'\n');
  process.exitCode = 1;
}
