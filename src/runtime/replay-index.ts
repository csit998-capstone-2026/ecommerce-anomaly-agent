import {HttpRequestError} from './requests.ts';

export type Binding={key:string;runId:string;intent:string;expiresAt:number};

export class KeyCapacityError extends HttpRequestError {
  readonly retryAfter:number;
  constructor(delayMs:number){
    super(429,'Retry protection is at capacity',undefined,'KEY_CAPACITY');
    this.retryAfter=Math.max(1,Math.ceil(delayMs/1000));
  }
}

/**
 * The map holds active, visible and protected keys. Only an evicted report's
 * key joins the expiry heap. A retained report must replay even after its TTL.
 * No individual timers or walks over live reports are needed on saturation.
 */
export function createReplayIndex(limit:number){
  const reserved=new Map<string,Binding>();
  const heap:Binding[]=[];
  let reclaimed=0,rejected=0;
  function sweep(now:number){
    while(heap.length&&heap[0]!.expiresAt<=now){
      reserved.delete(heap[0]!.key);
      reclaimed++;
      const last=heap.pop()!;
      if(!heap.length)break;
      let i=0;
      while(2*i+1<heap.length){
        let child=2*i+1;
        if(child+1<heap.length&&heap[child+1]!.expiresAt<heap[child]!.expiresAt)child++;
        if(last.expiresAt<=heap[child]!.expiresAt)break;
        heap[i]=heap[child]!;
        i=child;
      }
      heap[i]=last;
    }
  }
  function evict(binding:Binding,now:number){
    if(!Number.isFinite(binding.expiresAt)||reserved.get(binding.key)!==binding)throw Error('Unfinished or stale replay binding');
    let index=heap.length;
    heap.push(binding);
    while(index>0){
      const parent=Math.floor((index-1)/2);
      if(heap[parent]!.expiresAt<=binding.expiresAt)break;
      heap[index]=heap[parent]!;
      index=parent;
    }
    heap[index]=binding;
    sweep(now);
  }
  return {
    get(key:string,now:number){sweep(now);return reserved.get(key)},
    requireSpace(now:number){
      sweep(now);
      if(reserved.size<limit)return;
      rejected++;
      throw new KeyCapacityError(heap.length?heap[0]!.expiresAt-now:1000);
    },
    add(key:string,runId:string,intent:string){
      if(reserved.has(key)||reserved.size>=limit)throw Error('Replay key was not available');
      const binding={key,runId,intent,expiresAt:Infinity};
      reserved.set(key,binding);
      return binding;
    },
    evict,
    stats(now:number){
      sweep(now);
      return {limit,retained:reserved.size-heap.length,protected:heap.length,
        available:limit-reserved.size,reclaimed,rejected,
        nextReleaseMs:heap.length?Math.ceil(heap[0]!.expiresAt-now):null};
    }
  };
}
