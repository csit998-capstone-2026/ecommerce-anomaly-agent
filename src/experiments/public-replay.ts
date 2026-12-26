import {hash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {dataset,loadAggregates} from '../../eval/uci-replay.ts';

const root=new URL('../../',import.meta.url);
const record='eval/results/sensitivity-study.json';
const expected='bca5c2f136a8810f2484ff55148ea3c7922824a0906fcac11dd555552c44b19c';
const manifestDigest='0a0bad70132973f58ef2e12cb2c36e552d842b4baa3e9680c8d55a127de2e257';
const known=['scripts/sensitivity-study.ts','src/algorithms/sales-screen.ts','src/algorithms/daily-observations.ts',
  'eval/uci-replay.ts','scripts/confirmation.ts','scripts/operator-corpus.ts','data/uci-replay/daily.csv',
  'data/uci-replay/manifest.json','specs/002-operator-reliability/sensitivity.md'];
export const readPublicRecord=(name:string)=>readFile(new URL(name,root));

export async function publicReplay(read=readPublicRecord){
  const file=await read(record);
  if(hash('sha256',file)!==expected)throw Error('Public evaluation ledger changed');
  const data=JSON.parse(file.toString());
  await Promise.all(known.map(async name=>{
    if(hash('sha256',await read(name))!==data.source[name])throw Error('Public study source changed');
  }));
  if(data.version!=='screen-influence-1'||data.public.rows.length!==60||
      hash('sha256',JSON.stringify(data.public.rows))!==data.public.summary.rowsSha256)throw Error('Incomplete replay');
  return {version:data.version,fingerprint:expected,thresholds:data.thresholds,public:data.public,
    operator:data.operator,regression:data.regression};
}

// Public item codes only index a checked, fixed aggregate. No parameter becomes a filename.
let reading:ReturnType<typeof loadAggregates>|undefined;
export async function publicInput(id:string){
  reading??=loadAggregates().finally(()=>{reading=undefined;});
  const {manifest,daily,manifestSha256}=await reading;
  if(manifestSha256!==manifestDigest)throw Error('Public source differs from the release');
  const series=daily.get(id);
  return series?dataset(id,series,manifest):null;
}
