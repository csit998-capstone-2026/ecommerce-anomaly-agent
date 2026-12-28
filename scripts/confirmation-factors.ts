/** Exploratory 2^4 paired replay of the existing confirmation inputs. Never changes product defaults. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { diagnoseWithTools } from '../src/agent/diagnose.ts';
import { createJsonReadOnlyTools } from '../src/data/json-tools.ts';
import { METRIC_UNITS, type DiagnosticControls } from '../src/domain/contracts.ts';
import { confirmationData, fingerprints, decisionFor, type Label, type Prediction } from './confirmation.ts';
import { sourceSnapshot } from '../eval/source-snapshot.ts';

const keys = ['availability','weekday','phase','accounting'] as const;
export const switches = Array.from({length:16},(_,i)=>i.toString(2).padStart(4,'0'));
export function controlsFor(code:string):DiagnosticControls {
  assert.ok(switches.includes(code),'invalid control mask');
  return {availability:code[0]==='1',weekday:code[1]==='1',phase:code[2]==='1',accounting:code[3]==='1'};
}
type Row = {id:string;values:Prediction[]};
type Reference = {label:Label;base:Prediction;default:Prediction};

export function verifyEndpoints(rows:Row[],archive:Reference[]) {
  assert.equal(rows.length,archive.length);
  rows.forEach(({id,values},i)=>{
    assert.equal(id,archive[i]!.label.caseId);
    assert.deepEqual(values[0],archive[i]!.base);
    assert.deepEqual(values[15],archive[i]!.default);
  });
}

function count(p:Prediction,label:Label) {
  const correct=Number(label.primary===p.decision);
  const falseStrong=Number(!correct&&p.decision!=='defer');
  return {correct,falseStrong,missed:1-correct-falseStrong,reads:p.reads.length};
}

/** All effects are on minus off. Positive read counts mean extra work. */
export function paired(labels:Label[],rows:Row[],off:string,on:string) {
  const i=switches.indexOf(off),j=switches.indexOf(on);
  assert.ok(i>=0&&j>=0);
  const d={off,on,correct:0,falseStrong:0,missed:0,reads:0,won:0,lost:0,scenarios:{} as Record<string,number>};
  rows.forEach(({values},index)=>{
    const l=labels[index]!,a=count(values[i]!,l),b=count(values[j]!,l);
    const diff=b.correct-a.correct;
    if(diff) {
      d.scenarios[l.scenario]=(d.scenarios[l.scenario]??0)+diff;
      if(diff>0) d.won++; else d.lost++;
    }
    for (const key of ['correct','falseStrong','missed','reads'] as const) d[key]+=b[key]-a[key];
  });
  return d;
}

export function summarizeFactors(labels:Label[],rows:Row[]) {
  assert.ok(labels.length>0&&rows.length===labels.length);
  assert.equal(new Set(rows.map(row=>row.id)).size,rows.length);
  const cells=Object.fromEntries(switches.map(code=>[code,{correct:0,falseStrong:0,missed:0,reads:0}]));
  rows.forEach(({id,values},i)=>{
    const label=labels[i]!;
    assert.equal(id,label.caseId);
    assert.equal(values.length,switches.length);
    for(let j=0;j<switches.length;j++) {
      const p=values[j]!;
      assert.ok(['stockout','traffic_decline','conversion_decline','price_or_promotion_change','defer'].includes(p.decision));
      assert.ok(['supported','insufficient','needs_data','contradicted'].includes(p.status));
      assert.equal(p.status==='supported',p.decision!=='defer');
      assert.ok(p.reads.length>=2&&p.reads.length<=6);
      assert.deepEqual(p.reads.slice(0,2).sort(),['units_sold','visitors']);
      assert.ok(p.reads.every(metric=>Object.hasOwn(METRIC_UNITS,metric)));
      const cell=cells[switches[j]!]!,result=count(p,label);
      for (const key of ['correct','falseStrong','missed','reads'] as const) cell[key]+=result[key];
    }
  });
  const effects=Object.fromEntries(keys.map((key,i)=>{
    const pairs=switches.filter(s=>s[i]==='0').map(off=>
      paired(labels,rows,off,off.slice(0,i)+'1'+off.slice(i+1)));
    const diffs=pairs.map(x=>x.correct);
    return [key,{alone:pairs[0]!,full:pairs[7]!,range:[Math.min(...diffs),Math.max(...diffs)],pairs}];
  }));
  return {cells,effects};
}

const sha=(data:Buffer|string)=>createHash('sha256').update(data).digest('hex');
const file=new URL('../eval/results/confirmation-factors.json',import.meta.url);
async function main() {
  const check=process.argv[2]==='--check';
  assert.ok(check||process.argv[2]===undefined,'Expected --check or no arguments');
  const firstBytes=await readFile(new URL('../eval/results/confirmation-first.json',import.meta.url));
  const firstHash=sha(firstBytes);
  assert.equal(firstHash,'c49a16fbd9d780d7a7f4ae4c0b60742974b9da5687376ec72bc9cbbf0c26482f');
  const ref=JSON.parse(firstBytes.toString('utf8'));
  const data=confirmationData();
  assert.deepEqual(fingerprints(data),ref.fingerprints);
  const source=(await sourceSnapshot()).sourceSha256;
  const inputsBefore=fingerprints(data);
  const rows:Row[]=[];
  for (const input of data.inputs) {
    const values:Prediction[]=[];
    for(const code of switches) {
      const report=await diagnoseWithTools(input.diagnosisCase,createJsonReadOnlyTools(input),{
        synthetic:true,provenance:input.provenance,diagnosticControls:controlsFor(code),
      });
      const v=report.verification;
      values.push({decision:decisionFor(v.status,report.ranking[0]!.cause),status:v.status,reason:v.reason,
        reads:[...report.queriedMetrics],initial:v.initialCause??null,later:v.laterCause??null});
    }
    rows.push({id:input.diagnosisCase.caseId,values});
  }
  assert.deepEqual(fingerprints(data),inputsBefore);
  assert.equal((await sourceSnapshot()).sourceSha256,source);
  assert.deepEqual(data.labels,ref.rows.map((row:Reference)=>row.label));
  verifyEndpoints(rows,ref.rows);
  const summary=summarizeFactors(data.labels,rows);
  const record={scope:'Post-hoc synthetic replay. Same 24 SKUs and 288 scenarios. No new independent cases.',
    firstHash,source,keys,switches,summary,rows};
  if(check) assert.deepEqual(JSON.parse(await readFile(file,'utf8')),record);
  else await writeFile(file,JSON.stringify(record)+'\n',{flag:'wx'});
  console.log(check?'All combinations agree with the recorded replay.':'Archived the exploratory replay.');
  console.table(summary.cells);
  for(const key of keys) {
    const f=summary.effects[key]!;
    console.log(key,JSON.stringify({full:f.full,alone:f.alone.correct,range:f.range}));
  }
}
if(import.meta.main) await main();
