// Child process used only by followup-process.test.ts in its temporary database.
import assert from 'node:assert/strict';
import {dirname,basename,join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';
import {openLedger} from '../../scripts/followup/ledger.ts';
import {Problem} from '../../scripts/followup/model.ts';

const folder=process.argv[2]!;
assert.ok(process.send&&dirname(folder)===tmpdir().replace(/[\\/]+$/,'')&&/^shop-peers-[a-zA-Z0-9]+$/.test(basename(folder)));
const ledger=openLedger(folder);
process.once('disconnect',()=>ledger.close());
process.on('message',async (m:any)=>{
  if(m.mode==='after'){
    const result=ledger.save(m.create,()=>m.source);
    assert.equal(result.replayed,false);
    process.exit(31);
  }
  if(m.mode==='during'){
    // A test-only writer exits while its appended row is uncommitted.
    const raw=new DatabaseSync(join(folder,'followup.sqlite'));
    raw.exec('PRAGMA cache_size=1; BEGIN IMMEDIATE');
    raw.prepare(`INSERT INTO events(item,revision,command_key,intent,entry)
      SELECT item,2,'uncommitted','simulated',json_set(entry,'$.revision',2,'$.note',hex(zeroblob(32000)))
      FROM events WHERE item=? AND revision=1`).run(m.id);
    assert.equal(raw.prepare('SELECT COUNT(*) n FROM events').get()!.n,2);
    process.exit(32);
  }
  assert.equal(m.mode,'write');
  for(let i=0;i<=5;i++){
    try{
      const ack=ledger.save(m.command,()=>assert.fail('an edit should not read a diagnosis'));
      process.send!(ack);return;
    }catch(e){
      if(!(e instanceof Problem))throw e;
      if(e.code==='LEDGER_BUSY'&&i<5){await wait(20*(i+1));continue}
      process.send!({code:e.code});return;
    }
  }
});
process.send!('ready');
