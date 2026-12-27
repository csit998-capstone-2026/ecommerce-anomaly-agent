const work=agent.createSession(progress=>self.postMessage({progress}));
self.addEventListener('message',async e=>{
  const {seq,action}=e.data;
  try{
    const data=await work.perform(action);
    self.postMessage({seq,data});
  }catch(error){
    const fallback=action.type==='start'?'诊断未完成。请重新选择原始数据后重试。':'无法核对这份资料，请查看格式和版本。';
    // Errors surfaced here come from our file and intake checks. A worker
    // traceback, file name or host path never becomes a page message.
    const known=error instanceof Error&&typeof error.message==='string'&&error.message.length<=180&&
      /[\u4e00-\u9fff]/u.test(error.message)&&!/[<>\\]/.test(error.message);
    self.postMessage({seq,error:known?error.message:fallback});
  }
});
