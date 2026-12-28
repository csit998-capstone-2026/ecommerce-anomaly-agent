import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateCommerceData } from './generate-commerce-data.ts';
import { generateMechanismData } from './generate-mechanism-data.ts';

const streams = ['scheduler', 'budget', 'policy'] as const;
const project = fileURLToPath(new URL('../', import.meta.url));
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

function json(data: unknown) {
  if (!Array.isArray(data)) return JSON.stringify(data, null, 2) + '\n';
  return '[\n' + data.map(row => JSON.stringify(row)).join(',\n') + '\n]\n';
}

async function generate(target: string, seed: number) {
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('Expected an unsigned 32-bit seed');
  const files = new Map<string, string>();
  const counts: Record<string, Record<string, number>> = {};
  const examples: {caseId: string; stratum: string; file: string}[] = [];
  const generatorSha256: Record<string,string> = {};
  for (const file of ['scripts/generate-commerce-data.ts','scripts/generate-mechanism-data.ts','scripts/generate-mock-bundle.ts']) {
    generatorSha256[file] = sha(await readFile(path.join(project, file)));
  }
  const allIds = new Set<string>();
  const addId = (id: string) => {
    if (!id || allIds.has(id)) throw new Error('Missing or duplicate ID: ' + id);
    allIds.add(id);
  };
  for (const split of ['development', 'evaluation'] as const) {
    counts[split] = {};
    const bundle = generateMechanismData(seed, split);
    for (const stream of streams) {
      const rows = bundle[stream];
      rows.forEach(row => addId(row.caseId));
      files.set(split+'/'+stream+'.inputs.json', json(rows.map(({caseId, input}) => ({caseId, input}))));
      files.set(split+'/'+stream+'.labels.json', json(rows.map(({input, ...metadata}) => metadata)));
      counts[split][stream] = rows.length;
    }
    const {datasets, labels, annotations} = generateCommerceData(seed, split);
    datasets.forEach(d => addId(d.diagnosisCase.caseId));
    files.set(split+'/commerce.inputs.json', json(datasets));
    files.set(split+'/commerce.labels.json', json(labels));
    files.set(split+'/commerce.annotations.json', json(annotations));
    counts[split].commerce = datasets.length;
    if (split === 'development') {
      const seen = new Set<string>();
      const byId = new Map(datasets.map(d => [d.diagnosisCase.caseId, d]));
      for (const label of labels) {
        const stratum = !label.decisionSupported ? 'insufficient' : label.causes.length > 1 ? 'mixed' : label.causes[0];
        if (seen.has(stratum)) continue;
        seen.add(stratum);
        const file = 'examples/sample-' + String(examples.length+1).padStart(2,'0') + '.json';
        files.set(file, json(byId.get(label.caseId)));
        examples.push({caseId: label.caseId, stratum, file});
      }
      if (seen.size !== 6) throw new Error('Expected six development example categories');
    }
  }
  const sha256 = Object.fromEntries([...files.entries()].map(([name, data]) => [name, sha(data)]));
  files.set('manifest.json', json({version:'mock-v1', seed, synthetic:true, labelSource:'scripted scenarios',
    counts, examples, generatorSha256, sha256}));
  const exists = await stat(target).then(s => s.isDirectory(), (e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return false;
    throw e;
  });
  if (exists) {
    for (const [name, data] of files) {
      const actual = await readFile(path.join(target,name));
      if (sha(actual) !== sha(data)) throw new Error('Existing bundle differs at ' + name + '. Choose a new destination.');
    }
    console.log('Verified existing bundle: ' + target);
    return;
  }
  const parent = path.dirname(target);
  await mkdir(parent,{recursive:true});
  const staging = await mkdtemp(path.join(parent,'.mock-build-'));
  try {
    for (const [name, data] of files) {
      const out = path.join(staging,name);
      await mkdir(path.dirname(out),{recursive:true});
      await writeFile(out,data);
    }
    await rename(staging,target);
  } finally {
    await rm(staging,{recursive:true,force:true});
  }
  console.log('Generated ' + allIds.size + ' mock cases at ' + target);
}

try {
  const args = process.argv.slice(2);
  if (args.length > 2) throw new Error('Usage: node scripts/generate-mock-bundle.ts [new-directory] [seed]');
  await generate(path.resolve(args[0] ?? path.join(project,'data/mock-v1/files')), Number(args[1] ?? 20261202));
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
  process.exitCode = 1;
}
