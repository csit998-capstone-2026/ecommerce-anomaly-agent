import {hash} from 'node:crypto';
import {planRead} from '../../src/algorithms/read-routing.ts';
import type {Metric} from '../../src/domain/contracts.ts';
import type {Offer} from '../grouped-routing.ts';
import {makeRetryPlanner,retryKey,retrySlots} from './choice.js';

export const engine=makeRetryPlanner(planRead);

export function bucketFor(version:string,metric:Metric,failedId:string){
  const material=retryKey(version,metric,failedId);
  return hash('sha256',material,'buffer')[0]!%retrySlots;
}

/** Experimental ranking of current eligible quotes only. Execution is always
 * subject to the ordinary authorization, snapshot and price checks. */
export function suggestRetry(vetted:readonly Offer[],remaining:number,failed:Offer,version:string,metric:Metric){
  const result=engine.plan(vetted,remaining,failed);
  const slot=bucketFor(version,metric,failed.id);
  const choice=engine.pick(result,'balanced',slot);
  return {choice,slot,reference:result.reference,cap:result.cap,reason:result.reason};
}
