/** A job can finish before an installed adapter honours its AbortSignal.
 * Return its slot only when the job AND all its real calls have settled. */
export function createReadLimits(){
  const stats={perTask:2,peak:0,blocked:0,deferred:0,draining:0,timeouts:0};
  let active=0;
  function open(parent:AbortSignal){
    const stop=new AbortController();
    const owner=AbortSignal.any([parent,stop.signal]);
    let pending=0,closed=false,timedOut=false,release:(()=>void)|undefined;
    function begin(requested?:AbortSignal){
      if(closed||owner.aborted||requested?.aborted||pending>=stats.perTask){
        stats.blocked++;
        owner.throwIfAborted();
        requested?.throwIfAborted();
        throw Error('Read unavailable for this diagnosis');
      }
      const signal=requested?AbortSignal.any([requested,owner]):owner;
      pending++;
      stats.peak=Math.max(stats.peak,++active);
      let waiting=false;
      const onAbort=()=>{
        waiting=true;
        stats.draining++;
        if(signal.reason instanceof Error&&signal.reason.name==='ToolTimeoutError'){
          stats.timeouts++;
          timedOut=true;
        }
      };
      signal.addEventListener('abort',onAbort,{once:true});
      let settled=false;
      return {signal,settle(){
        if(settled)return;
        settled=true;
        signal.removeEventListener('abort',onAbort);
        if(waiting)stats.draining--;
        pending--;
        active--;
        if(!pending&&closed){const done=release;release=undefined;done?.()}
      }};
    }
    return {begin,get timedOut(){return timedOut},close(done:()=>void){
      if(closed)return;
      closed=true;
      if(!pending)return done();
      stats.deferred++;
      release=done;
      stop.abort();
    }};
  }
  return {open,snapshot:()=>({...stats})};
}
export type ReadLifetime=ReturnType<ReturnType<typeof createReadLimits>['open']>;
