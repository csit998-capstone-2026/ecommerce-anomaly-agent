// Private synchronous client for the controlled between-page experiment.
// Requests go only to a temporary desk process opened by the test.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {meter,prefix,items} from '../desk-study/client.ts';
import {itemId} from '../followup/model.ts';

if(import.meta.main){
  try{
    assert.equal(process.argv.length,2);
    const {base,cmd}=JSON.parse(readFileSync(0,'utf8'));
    assert.match(base,/^http:\/\/127\.0\.0\.1:\d{1,5}$/);
    const id=cmd.path.split('/').at(-1);
    assert.ok(cmd.path===prefix||itemId(id)&&cmd.path===items(id));
    assert.ok(itemId(cmd.key)&&cmd.body.owner==='演练');
    const m=meter();
    const result=await m.send({base,stop:async()=>{}},cmd,201);
    console.log(JSON.stringify({result,requests:m.stats.requests,busy:m.stats.busy}));
  }catch{
    process.exitCode=1;
  }
}
