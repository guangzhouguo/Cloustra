/** Explicit local validation launcher. Runs the NORMAL channel/host entrypoint.
 * Own checkout/data only; never adopts or stops an existing listener. */
import {spawn,execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {closeSync,existsSync,mkdirSync,openSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const evidence=join(root,'.local/p21-live'),dataDir=join(root,'.local/development');
const save=(name,value)=>writeFileSync(join(evidence,name),JSON.stringify(value,null,2)+'\n',{mode:0o600});
const ensure=(v,message)=>{if(!v)throw Error(message);};
export async function startP21Host({port,enabled=false,codexBin,model='gpt-6.1-sol',credentialFile}={}){
 mkdirSync(evidence,{recursive:true,mode:0o700});
 ensure(Number.isInteger(port)&&port>=1024&&port<=65535&&!['4327','4337','4317','4318'].includes(String(port)),'P21_ISOLATED_PORT_REQUIRED');
 const probe=createServer();await new Promise((yes,no)=>{probe.once('error',no);probe.listen(port,'127.0.0.1',yes)});await new Promise(yes=>probe.close(yes));
 const env={...process.env,BUTLER_DEV_PORT:String(port)};
 for(const key of ['MAC_BUTLER_ORCHESTRATION_ENABLED','MAC_BUTLER_CODE_TASKS_ENABLED','MAC_BUTLER_CODE_PROFILES','MAC_BUTLER_CODE_CREDENTIAL_FILE','MAC_BUTLER_CODE_WORKER_MODEL','BUTLER_DEV_DATA_DIR'])delete env[key];
 if(enabled){ensure(codexBin&&credentialFile,'P21_EXPLICIT_RUNTIME_REFERENCES_REQUIRED');Object.assign(env,{MAC_BUTLER_ORCHESTRATION_ENABLED:'1',MAC_BUTLER_CODE_TASKS_ENABLED:'1',MAC_BUTLER_ORCHESTRATION_CODEX:codexBin,MAC_BUTLER_CODE_MODEL:model,MAC_BUTLER_CODE_CREDENTIAL_FILE:credentialFile,MAC_BUTLER_CODE_WORKER_MODEL:'deepseek-flash'});}
 const log=join(evidence,`host-${Date.now()}-${enabled?'enabled':'disabled'}.log`),fd=openSync(log,'wx',0o600);
 const child=spawn(process.execPath,['scripts/run-channel.mjs','start'],{cwd:root,env,stdio:['ignore',fd,fd],detached:true});closeSync(fd);child.unref();
 const url=`http://127.0.0.1:${port}`,deadline=Date.now()+45000;
 while(Date.now()<deadline){
  ensure(child.exitCode===null&&child.signalCode===null,'P21_HOST_START_FAILED');
  try{const r=await fetch(url+'/api/health',{signal:AbortSignal.timeout(1000)});if(r.ok){
   const pid=Number(readFileSync(join(dataDir,'server.pid'),'utf8'));
   const command=execFileSync('/bin/ps',['-p',String(pid),'-o','command='],{encoding:'utf8'}).trim();
   ensure(command.includes(join(root,'dist/server/server/index.js')),'P21_HOST_IDENTITY_MISMATCH');
   const state={root,dataDir,url,port,launcherPid:child.pid,pid,command,enabled,log,health:await r.json(),at:Date.now()};save('host.private.json',state);save(`host-start-${state.at}.private.json`,state);return state;
  }}catch(e){if(e.message==='P21_HOST_IDENTITY_MISMATCH')throw e;}await delay(300);
 }
 // Leave failed-start evidence intact; only terminate the launcher we just created.
 child.kill('SIGTERM');throw Error('P21_HOST_START_TIMEOUT');
}
export async function stopP21Host(signal='SIGTERM'){
 const state=JSON.parse(readFileSync(join(evidence,'host.private.json'),'utf8'));
 ensure(['SIGTERM','SIGKILL'].includes(signal)&&state.root===root&&state.dataDir===dataDir&&Number.isInteger(state.pid),'P21_OWN_HOST_REQUIRED');
 const command=execFileSync('/bin/ps',['-p',String(state.pid),'-o','command='],{encoding:'utf8'}).trim();
 ensure(command===state.command&&command.includes(join(root,'dist/server/server/index.js')),'P21_HOST_IDENTITY_CHANGED');
 const health=await(await fetch(state.url+'/api/health',{signal:AbortSignal.timeout(3000)})).json();
 ensure(health.instanceId===state.health.instanceId,'P21_HOST_INSTANCE_CHANGED');
 process.kill(state.pid,signal);save(`host-stop-${Date.now()}.private.json`,{pid:state.pid,signal,at:Date.now()});
 const deadline=Date.now()+30000;
 for(;;){let alive=true;try{process.kill(state.pid,0)}catch{alive=false;}if(!alive)return;ensure(Date.now()<deadline,'P21_HOST_STOP_TIMEOUT');await delay(250);}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const a=process.argv.slice(2),value=k=>a[a.indexOf(k)+1];
 if(a[0]==='stop')await stopP21Host(a.includes('--kill')?'SIGKILL':'SIGTERM');
 else{ensure(a[0]==='start'&&a.includes('--port'),'Usage: start --port N [--enabled --codex PATH --credential-file PATH] | stop [--kill]');console.log(JSON.stringify(await startP21Host({port:Number(value('--port')),enabled:a.includes('--enabled'),codexBin:a.includes('--codex')?value('--codex'):undefined,credentialFile:a.includes('--credential-file')?value('--credential-file'):undefined})));}
}
