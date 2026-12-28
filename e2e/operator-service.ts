import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import type { TestContext } from 'node:test';
import { createAppServer, type RunStoreOptions } from '../src/server.ts';

export async function start(t:TestContext, options:RunStoreOptions={}) {
  const server = createAppServer(options);
  server.listen(0, '127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:'+address.port;
  async function call(path:string, data?:unknown, headers:Record<string,string>={}) {
    const r=await fetch(base+path,{ method:data===undefined?'GET':'POST',
      headers:{'content-type':'application/json',...headers},
      body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(7000)});
    return { status:r.status,headers:r.headers,data:await r.json() };
  }
  const example=(await call('/api/datasets/samples/02')).data;
  const submit=(key?:string,d=example,version?:string)=>call('/api/runs',d,{
    ...(key===undefined?{}:{'Idempotency-Key':key}),...(version?{'X-Input-Version':version}:{})});
  async function finished(path:string) {
    for(let i=0;i<400;i++){
      const r=await call(path);assert.equal(r.status,200);
      if(!['queued','running'].includes(r.data.status))return r.data;
      await wait(5);
    }
    throw Error('test task remained active');
  }
  return {base,call,example,submit,finished};
}
