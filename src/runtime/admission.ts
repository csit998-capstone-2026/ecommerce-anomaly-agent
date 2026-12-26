import { HttpRequestError } from './requests.ts';

/** Hard physical limits. A cancelled Promise can still have live work behind it. */
export function createAdmission(maxConcurrent:number, maxBodyReads:number, runTimeoutMs:number,
  hasWaiters:()=>boolean, onRelease:()=>void) {
  const ingress={limit:maxBodyReads,active:0,peak:0,accepted:0,failed:0,rejected:0};
  const direct={active:0,accepted:0,completed:0,failed:0,rejected:0,timedOut:0,disconnected:0};
  let occupied=0,peak=0,stopped=false;

  function take(){
    if(stopped||occupied>=maxConcurrent)return;
    occupied++;
    peak=Math.max(peak,occupied);
    let released=false;
    return ()=>{
      if(released)return;
      released=true;
      occupied--;
      onRelease();
    };
  }

  async function receive<T>(work:()=>Promise<T>):Promise<T>{
    if(ingress.active>=maxBodyReads){
      ingress.rejected++;
      throw new HttpRequestError(429,'Too many simultaneous uploads',undefined,'UPLOAD_CAPACITY');
    }
    ingress.accepted++;
    ingress.active++;
    ingress.peak=Math.max(ingress.peak,ingress.active);
    try{return await work();}
    catch(e){ingress.failed++;throw e;}
    finally{ingress.active--;}
  }

  /** No-queue lane for one-shot reads. Existing waiters always have priority. */
  function immediate<T>(work:(signal:AbortSignal,checkpoint:()=>void)=>Promise<T>, disconnected?:AbortSignal,
    afterWork?:(release:()=>void)=>void):Promise<T>{
    if(stopped)throw new HttpRequestError(503,'Run service is stopping');
    const release=hasWaiters()?undefined:take();
    if(!release){
      direct.rejected++;
      throw new HttpRequestError(429,'Run capacity is full; retry later',undefined,'CAPACITY');
    }
    direct.active++;
    direct.accepted++;
    const begin=performance.now();
    const controller=new AbortController();
    const reply=Promise.withResolvers<T>();
    let done=false;
    const cleanup=()=>{
      done=true;
      direct.active--;
      clearTimeout(timer);
      disconnected?.removeEventListener('abort',onClose);
    };
    function interrupt(kind:'disconnected'|'timedOut'){
      if(done)return;
      cleanup();
      direct[kind]++;
      direct.failed++;
      reply.reject(kind==='timedOut'?
        new HttpRequestError(504,'One-shot diagnosis timed out',undefined,'DEADLINE'):
        new HttpRequestError(408,'Client disconnected',undefined,'DISCONNECTED'));
      controller.abort();
    }
    const timer=setTimeout(()=>interrupt('timedOut'),runTimeoutMs);
    const onClose=()=>interrupt('disconnected');
    if(disconnected?.aborted)onClose();
    else disconnected?.addEventListener('abort',onClose,{once:true});
    const checkpoint=()=>{
      if(!done&&performance.now()-begin>=runTimeoutMs)interrupt('timedOut');
    };
    async function invoke(){
      try{
        if(done)return;
        const value=await work(controller.signal,checkpoint);
        if(done)return;
        // A CPU-heavy adapter may have kept the timer from firing.
        if(performance.now()-begin>=runTimeoutMs)return interrupt('timedOut');
        cleanup();
        direct.completed++;
        reply.resolve(value);
      }catch(error){
        if(done)return;
        if(performance.now()-begin>=runTimeoutMs)return interrupt('timedOut');
        cleanup();
        direct.failed++;
        if(error instanceof HttpRequestError&&error.code==='TOOL_DEADLINE')direct.timedOut++;
        reply.reject(error);
      }finally{
        if(afterWork)afterWork(release!);
        else release!();
      }
    }
    void invoke();
    return reply.promise;
  }
  return {take,immediate,receive,stop(){stopped=true;},stats(running:number){
    return {direct:{...direct},ingress:{...ingress},
      capacity:{maxConcurrent,peak,occupied,running,draining:Math.max(0,occupied-running-direct.active)}};
  }};
}
