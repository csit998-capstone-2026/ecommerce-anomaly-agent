import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,open,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Give the independent checker a completed, finite, read-only file. Large
// synchronous stdin transfers stalled on the host during the first replay.
export async function auditFile(script:string,file:string,text:string,parent=tmpdir()){
  const work=await mkdtemp(join(parent,'retail-audit-'));
  const input=join(work,'totals.json');
  try{
    await writeFile(input,text,{flag:'wx',mode:0o600});
    const handle=await open(input,'r');
    try{
      const child=spawn('python3',['-I',script,file],{stdio:[handle.fd,'pipe','ignore'],timeout:300000});
      const output=await new Promise<string>((resolve,reject)=>{
        let result='';
        child.stdout!.setEncoding('utf8').on('data',s=>{
          result+=s;
          if(result.length>1024)child.kill();
        });
        child.once('error',()=>reject(Error('Independent auditor unavailable')));
        child.once('close',code=>resolve(code===0?result.trim():''));
      });
      assert.equal(output==='verified',true,'Independent check failed');
    }finally{await handle.close()}
  }finally{await rm(work,{recursive:true,force:true})}
}
