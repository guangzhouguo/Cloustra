import {createServer} from 'node:http';
import {mkdtempSync,writeFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
async function port(){const server=createServer();await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const n=(server.address() as {port:number}).port;await new Promise<void>(r=>server.close(()=>r()));return n;}
export async function startMeetingSFU(){
 const executable=process.env.LIVEKIT_TEST_BINARY??resolve('.local/test-runtime/livekit/1.13.10/livekit-server');if(!existsSync(executable))throw Error('Missing verified LIVEKIT_TEST_BINARY; real media checks cannot be skipped.');
 const directory=mkdtempSync(join(tmpdir(),'cloustra-meeting-sfu-')),signal=await port(),tcp=await port(),udp=await port(),apiKey='test-key',apiSecret='test-key-secret-that-is-at-least-32-characters',config=join(directory,'livekit.yaml');
 writeFileSync(config,`port: ${signal}\nbind_addresses: [127.0.0.1]\nrtc:\n  tcp_port: ${tcp}\n  udp_port: ${udp}\n  use_external_ip: false\nkeys:\n  ${apiKey}: ${apiSecret}\n`,{mode:0o600});const internalUrl='http://127.0.0.1:'+signal,child=spawn(executable,['--config',config,'--node-ip','127.0.0.1'],{stdio:['ignore','pipe','pipe']});let log='';child.stdout.on('data',d=>log+=d);child.stderr.on('data',d=>log+=d);
 for(let i=0;i<100;i++){try{if((await fetch(internalUrl)).ok)return {internalUrl,apiKey,apiSecret,log:()=>log,close:async()=>{const exited=new Promise<void>(r=>child.once('exit',()=>r()));child.kill('SIGTERM');await exited;rmSync(directory,{recursive:true,force:true});}};}catch{}if(child.exitCode!==null)break;await new Promise(r=>setTimeout(r,100));}
 child.kill('SIGTERM');rmSync(directory,{recursive:true,force:true});throw Error('SFU failed to start: '+log.slice(-2000));
}
