import {writeFile,access} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isolated,runStage} from '../verify-clean.ts';
import {originals} from './version.ts';
import assert from 'node:assert/strict';

if(import.meta.main){
  assert.deepEqual(process.argv.slice(2),['--check']);
  const bytes=await originals();
  await isolated(fileURLToPath(new URL('../../',import.meta.url)),async dir=>{
    await assert.rejects(access(join(dir,'data','local')));
    for(const [filename,source] of Object.entries(bytes))await writeFile(join(dir,filename),source);
    // Prove that the original evaluators recognize their own evidence with
    // unmodified runtime entry points, rather than just comparing stored IDs.
    for(const args of [['scripts/desk-study.ts','--check-capacity'],['scripts/desk-contention.ts','--check'],
      ['scripts/copy-study.ts','--check']])await runStage(dir,'original '+args.join(' '),args);
    const digest=JSON.stringify(["808de9d0ca3903fcc15a5a38094235d2855ab19b358d0ae0697b05e9ff30f081","444dc6aae01b9e6fc6ab749ec114d93a17e33e96aec47b0d4628e270d659235a","ebfec3bf1c5d9ac64c74444533962d3cfe0619abb84d876de2fe66645fc07131","63b65f448664cc3356e70c76304cea0599ee9487ec80deed32f8677a97b6d54d"]);
    await runStage(dir,'cross-check original stamps',['--input-type=module','-e',`
      import {identity} from './scripts/desk-study.ts';
      import {signature} from './scripts/desk-midnight.ts';
      import {lock} from './scripts/desk-contention.ts';
      import {copyLock} from './scripts/copy-study.ts';
      import assert from 'node:assert/strict';
      const ids=[(await identity()).digest,await lock(),await signature(),await copyLock()];
      assert.deepEqual(ids,${digest});
    `]);
    console.log('Original desk programs verified in isolation.');
  });
}
