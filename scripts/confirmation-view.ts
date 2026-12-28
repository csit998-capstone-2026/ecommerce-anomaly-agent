import assert from 'node:assert/strict';
import {hash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {dirname,resolve} from 'node:path';
import {confirmationData,fingerprints,summarize} from './confirmation.ts';

export async function renderReview() {
  const data=confirmationData();
  const archive=await readFile(new URL('../eval/results/confirmation-first.json',import.meta.url));
  assert.equal(hash('sha256',archive),'c49a16fbd9d780d7a7f4ae4c0b60742974b9da5687376ec72bc9cbbf0c26482f');
  const {fingerprints:expected,rows,summary}=JSON.parse(archive.toString());
  assert.deepEqual(fingerprints(data),expected);
  assert.deepEqual(summarize(rows),summary);
  assert.deepEqual(rows.map((r:{label:unknown})=>r.label),data.labels);
  const records=data.inputs.map((input,i)=>{
    const daily=new Map<string,Record<string,number|null>>();
    for (const row of input.observations) {
      const values=daily.get(row.observedDate)??{};
      values[row.metric]=row.status==='ok'?row.value:null;
      daily.set(row.observedDate,values);
    }
    return {...rows[i],onset:input.diagnosisCase.anomalyWindow.start,
      daily:[...daily.entries()].sort(([a],[b])=>a.localeCompare(b)),
      encoded:gzipSync(JSON.stringify(input)).toString('base64')};
  });
  const template=await readFile(new URL('../docs/confirmation-view/template.html',import.meta.url),'utf8');
  return template.replace('/*INSERT_RESULTS*/',()=>JSON.stringify({records,summary}).replaceAll('<','\\u003c'));
}

if(import.meta.main){
  const target=resolve(process.argv[2]??'dist/confirmation-report.html');
  const html=await renderReview();
  await mkdir(dirname(target),{recursive:true});
  await writeFile(target,html);
  console.log('Generated comparison from the original confirmation inputs and predictions',target);
}
