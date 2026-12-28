function localWalk({selected,current,channel,artifact}){
  const panel=byId('walk-report');
  const area=byId('operations');
  const walk=mountWalk(panel,callbacks=>{
    const r=selected(),owner=current();
    if(!area.open||!r||!owner)throw Error();
    const wire=channel(callbacks);
    const live=()=>current()===owner&&selected()===r&&area.open&&panel.open;
    return {id:r.runId,version:r.inputVersion,outcome:r.outcome,current:live,wire,
      end:()=>wire.end(),
      async read(){
        const file=await artifact(),d=r.scope;
        if(!live()||!callbacks.alive(wire))throw Error();
        const scope={sku:d.skuId,store:d.storeId,before:d.baselineWindow,after:d.anomalyWindow,outcome:r.outcome};
        return wire.send({type:'walk',file,runId:r.runId,inputVersion:r.inputVersion,scope});
      }
    };
  },names);
  area.querySelector('summary').addEventListener('click',()=>{if(area.open)walk.close()});
  area.addEventListener('toggle',()=>{if(!area.open)walk.close()});
  window.addEventListener('pagehide',walk.close);
  return walk;
}
