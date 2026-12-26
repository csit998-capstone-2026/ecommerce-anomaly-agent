import {hash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {readRepairInput,resultPath,repairSources} from '../../eval/repair-sources.ts';
import {summarizeTrials,type compareStrategies} from '../../eval/repair-study.ts';

const expected='dc58c3c4e9814c3df16337089b4701bf9fad4f4a14adb25c666076091f884053';
type RecordRow=Awaited<ReturnType<typeof compareStrategies>>;

export async function repairReview(read=readRepairInput){
  const [file,source]=await Promise.all([read(resultPath),repairSources(read)]);
  if(hash('sha256',file)!==expected)throw Error('Read experiment ledger changed');
  const stored=JSON.parse(file.toString());
  if(stored.schema!=='snapshot-repair-1'||!isDeepStrictEqual(stored.source,source)||
    hash('sha256',JSON.stringify(stored.rows))!==stored.rowsDigest)throw Error('Read experiment inputs changed');
  const rows:RecordRow[]=stored.rows;
  const summary=summarizeTrials(rows);
  if(!isDeepStrictEqual(summary,stored.summary))throw Error('Inconsistent comparison');
  // Show the same fixed synthetic sample and metric, including uncontested controls.
  const traces=Object.fromEntries(rows.filter(row=>row.sample===2&&(!row.metric||row.metric==='units_sold'))
    .map(({sample,metric,fault,results:{restart,local}})=>[fault,{sample,metric,restart,local}]));
  if(Object.keys(traces).length!==8)throw Error('Incomplete call traces');
  return {schema:stored.schema,digest:expected,controlled:true,syntheticInputs:11,publicInputs:1,summary,traces};
}
let pending:ReturnType<typeof repairReview>|undefined;
export function sharedRepairReview(){
  pending??=repairReview().finally(()=>{pending=undefined});
  return pending;
}
