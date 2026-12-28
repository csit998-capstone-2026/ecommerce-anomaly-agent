import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {buildDashboard,handleAppRequest,readJsonBody,type RunStoreOptions} from '../../src/server.ts';
import {createRunStore} from '../../src/runtime/run-store.ts';
import {HttpRequestError} from '../../src/runtime/requests.ts';
import {createRequestMetrics,requestId} from '../../src/runtime/http-telemetry.ts';
import {openLedger} from './ledger.ts';
import type {OpenFile} from './connection.ts';
import {deskPage,content} from './public.ts';
import {type Source,Problem,command,exact,itemId,runId,sourceOf,keyDigest} from './model.ts';

const root='/api/followup';
const protection={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer','Cross-Origin-Resource-Policy':'same-origin','X-Frame-Options':'DENY'};

function send(res:ServerResponse,status:number,data:unknown,extra:Record<string,string>={}){
  if(res.destroyed||res.writableEnded)return;
  res.writeHead(status,{...protection,'Content-Type':'application/json; charset=utf-8','X-Request-ID':requestId(res),
    ...status>=400&&{Connection:'close'},...extra});
  res.end(JSON.stringify(data));
}
function local(req:IncomingMessage){
  const {host,origin}=req.headers;
  const port=req.socket.localPort;
  if(!port||!['127.0.0.1','localhost'].some(s=>host===s+':'+port||port===80&&host===s))
    throw new Problem(403,'LOCAL_ONLY');
  if(origin!==undefined&&origin!=='http://'+host)throw new Problem(403,'LOCAL_ONLY');
}
function permitted(req:IncomingMessage){
  local(req);
  const site=req.headers['sec-fetch-site'];
  if(req.headers['x-followup']!=='1'||site&&site!=='same-origin')throw new Problem(403,'LOCAL_ONLY');
  if(req.url?.includes('?')||req.url?.includes('#'))throw new Problem(400,'INVALID_PATH');
}

function routes(store:ReturnType<typeof createRunStore>,ledger:ReturnType<typeof openLedger>){
  // Reconstruct unregistered intermediates from retained tasks only. The client supplies no business values.
  function predecessor(child:Source){
    const live=store.get(child.runId);
    const meta=live?.report?.revision;
    if(!meta||live!.inputVersion!==child.inputVersion||meta.parentVersion!==child.parentVersion||
        !Number.isSafeInteger(meta.sequence)||meta.sequence<1)throw new Problem(409,'MISSING_LINK');
    if(meta.sequence===1)return null; // The original file is already identified by its digest.
    const previous=store.get(meta.parentRunId);
    if(!previous||previous.report?.revision?.sequence!==meta.sequence-1)throw new Problem(409,'MISSING_LINK');
    return sourceOf(previous,{runId:meta.parentRunId,inputVersion:meta.parentVersion},child.runId);
  }
  return async(req:IncomingMessage,res:ServerResponse)=>{
    permitted(req);
    const part=req.url!.slice(root.length);
    const item=part.startsWith('/items/')?part.slice(7):null;
    if(item!==null&&!itemId(item))throw new Problem(404,'ITEM_GONE');
    if(req.method==='GET'){
      if(part===''){
        const items=ledger.list();
        return send(res,200,{items,count:items.length});
      }
      if(part==='/stats')return send(res,200,ledger.metrics());
      if(part.startsWith('/runs/')&&runId(part.slice(6))){
        const id=part.slice(6);
        const live=store.get(id);
        if(!live)throw new Problem(404,'RUN_GONE');
        const source=sourceOf(live,{runId:id,inputVersion:live.inputVersion});
        const draft=ledger.preview(source,predecessor);
        // Previews are ephemeral. Keep metric/day pairs outside the persisted source object.
        const changes=(draft.existingId||draft.relatedId?[]:[...(draft.via??[]),source]).flatMap(s=>{
          const slots=store.get(s.runId)?.report?.revision?.changes;
          return slots?[{runId:s.runId,items:slots.map(({metric,observedDate})=>({metric,observedDate}))}]:[];
        });
        return send(res,200,{...draft,...changes.length&&{changes}});
      }
      if(item){
        const history=ledger.history(item);
        if(!history.length)throw new Problem(404,'ITEM_GONE');
        return send(res,200,{history},{ETag:'"'+history.at(-1)!.revision+'"'});
      }
    }
    if(req.method==='POST'&&(part===''||item||part==='/receipt')){
      const size=req.headers['content-length'];
      if(size===undefined)throw new Problem(411,'LENGTH_REQUIRED');
      if(Number(size)>8192)throw new Problem(413,'FORM_TOO_LARGE');
      const key=req.headers['idempotency-key'];
      const body=await store.receive(()=>readJsonBody(req,3500));
      if(part==='/receipt'){
        if(!exact(body,[]))throw new Problem(400,'INVALID_FORM');
        const receipt=ledger.find(keyDigest(key));
        if(!receipt)throw new Problem(404,'UNKNOWN_RECEIPT');
        return send(res,200,receipt,{'X-Followup-Key':keyDigest(key)});
      }
      const cmd=command(body,key,item,req.headers['if-match']);
      const receipt=ledger.save(cmd,ref=>sourceOf(store.get(ref.runId),ref),predecessor);
      return send(res,receipt.replayed?200:201,receipt,{'X-Followup-Key':cmd.key});
    }
    throw new Problem(405,'INVALID_ROUTE');
  };
}

export function createDesk(folder:string,options:RunStoreOptions={},make?:OpenFile){
  const store=createRunStore(buildDashboard,options);
  const appMetrics=createRequestMetrics(),ledger=openLedger(folder,make);
  const api=routes(store,ledger);
  const pending=new Set<ServerResponse>();
  let closing:Promise<void>|undefined;
  function report(res:ServerResponse,error:unknown){
    if(res.headersSent){res.destroy();return}
    if(error instanceof Problem||error instanceof HttpRequestError){
      const status=error.status;
      send(res,status,{code:error.code??'INVALID_FORM',...error instanceof Problem&&error.itemId&&{itemId:error.itemId}},
        status===503||status===429?{'Retry-After':'1'}:{});
    }else send(res,500,{code:'INTERNAL'});
  }
  async function dispatch(req:IncomingMessage,res:ServerResponse){
    const path=req.url??'/';
    if(path.startsWith(root))return api(req,res);
    const target=path.split('?')[0]!;
    if(req.method==='GET'&&deskPage(target)){
      local(req);
      const {type,html}=await content(target);
      res.writeHead(200,{...protection,'Content-Type':type+'; charset=utf-8',
        ...target==='/followup'&&{'Content-Security-Policy':"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}});
      return res.end(html);
    }
    return handleAppRequest(req,res,store,options.contextTokenCounter,appMetrics);
  }
  const server=createServer({headersTimeout:10000,requestTimeout:15000},(req,res)=>{
    if(closing)return send(res,503,{code:'SHUTDOWN'});
    pending.add(res);
    res.once('close',()=>pending.delete(res));
    void dispatch(req,res).catch(error=>report(res,error));
  });
  server.once('close',()=>store.stop());
  async function stop(grace:number){
    const drain=store.shutdown(grace);
    for(const res of pending)if(!res.headersSent)res.setHeader('Connection','close');
    const closed=server.listening?new Promise<void>(resolve=>server.close(()=>resolve())):Promise.resolve();
    const cutoff=setTimeout(()=>server.closeAllConnections(),grace+500);
    try{await Promise.all([drain,closed])}
    finally{clearTimeout(cutoff);ledger.close()}
  }
  return Object.assign(server,{shutdown:(grace=5000)=>closing??=stop(grace)});
}
