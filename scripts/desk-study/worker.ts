import {launch} from '../followup/start.ts';

if(!process.send||process.argv.length!==3)throw Error('Requires a study controller');
try{
  const app=await launch(process.argv[2]!,0);
  if(!process.connected)await app.shutdown();
  else{
    process.once('disconnect',()=>{void app.shutdown().catch(()=>{process.exitCode=1})});
    process.send(app.base);
  }
}catch{process.exitCode=1;if(process.connected)process.disconnect()}
