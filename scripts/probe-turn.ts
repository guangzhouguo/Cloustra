import {readPrivateConfig, parseServer, supervise} from './lib/turn-probe.js';

const controller=new AbortController();
process.once('SIGINT',()=>controller.abort());
process.once('SIGTERM',()=>controller.abort());

// Credentials are passed over private child IPC, never in argv or output.
async function main(){
 const args=process.argv.slice(2);
 if(args.length!==2||args[0]!=='--config')throw new Error('CONFIG_INVALID');
 const config=await readPrivateConfig(args[1]);
 let failed=false;
 for(const server of config.iceServers)for(const url of server.urls){
  const started=performance.now();
  if(config.expiresAt<=Date.now()/1000)throw new Error('CONFIG_INVALID');
  const result=await supervise(new URL('./lib/turn-probe-worker.ts',import.meta.url),{config,url},20000,controller.signal);
  console.log(JSON.stringify({scope:'desktop-synthetic',protocol:parseServer(url,'turn').protocol,durationMs:Math.round(performance.now()-started),...result}));
  if(result.outcome!=='verified')failed=true;
  if(controller.signal.aborted){process.exitCode=1;return;}
 }
 process.exitCode=failed?1:0;
}
void main().catch(error=>{
 const code=error instanceof Error&&error.message==='CONFIG_INVALID'?'CONFIG_INVALID':'PROBE_FAILED';
 console.log(JSON.stringify({scope:'desktop-synthetic',outcome:'failed',code,echoes:0}));
 process.exitCode=1;
});
