function deskWalk(reportSource,source,layout,css,names){
  const target=document.getElementById('path-detail');
  const view=document.getElementById('view-workbench');
  if(!target||!view)return;
  const host=document.createElement('div'),style=document.createElement('style');
  style.textContent=css;
  const root=host.attachShadow({mode:'open'});
  const node=new DOMParser().parseFromString(layout,'text/html');
  root.append(style,...node.body.childNodes);
  host.id='decision-walk';host.hidden=true;target.after(host);
  const panel=root.getElementById('walk-report');
  const walk=mountWalk(panel,()=>{
    const r=reportSource.current();
    if(view.hidden||!r)throw Error();
    sourcePath(r);
    const {id,version,href,store,sku,before,after,outcome}=r;
    const scope={sku,store,before,after,outcome};
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(45000)]);
    const live=()=>!view.hidden&&panel.open&&!signal.aborted&&JSON.stringify(reportSource.current())===JSON.stringify(r);
    let worker;
    return {id,version,outcome,current:live,
      end(){controller.abort();worker?.terminate()},
      async read(){
        const res=await fetch(href,{signal,cache:'no-store',mode:'same-origin',redirect:'error'});
        if(!res.ok||!live())throw Error();
        const file=await boundedRecord(res,16*1048576);
        if(!live())throw Error();
        const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
        try{worker=new Worker(url)}finally{URL.revokeObjectURL(url)}
        return new Promise((resolve,reject)=>{
          const fail=()=>reject(Error());
          signal.addEventListener('abort',fail,{once:true});
          worker.onmessageerror=fail;
          worker.onerror=e=>{e.preventDefault();fail()};
          worker.onmessage=({data:m})=>{
            if(!live()||m?.seq!==1||!m.data||m.error)return fail();
            resolve(m.data);
          };
          worker.postMessage({seq:1,action:{type:'walk',file,runId:id,inputVersion:version,scope}});
        });
      }
    };
  },names);
  function sync(){
    walk.close();
    host.hidden=view.hidden||!reportSource.current();
  }
  reportSource.subscribe(sync);
  new MutationObserver(sync).observe(view,{attributes:true,attributeFilter:['hidden']});
  window.addEventListener('pagehide',walk.close);window.addEventListener('pageshow',sync);sync();
}
