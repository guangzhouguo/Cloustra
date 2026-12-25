#!/usr/bin/env node
// Pinned official Homebrew bottle; downloaded bytes are verified before extraction/execution.
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile,copyFile,mkdtemp,rm,chmod,rename} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir,release} from 'node:os';
import {execFileSync} from 'node:child_process';
const version='1.13.10',sha='037f1a28b30c8e321e3b32e437aaeddf34deebce932ac21f4ebf5ba6c6a82af3',size=17669514;
if(process.platform!=='darwin'||process.arch!=='arm64'||Number(release().split('.')[0])<25)throw Error('Use an independently verified LiveKit 1.13.10 executable and set LIVEKIT_TEST_BINARY on this platform; media tests are never silently skipped.');
const root=resolve('.local/test-runtime/livekit/'+version),bottle=join(root,'bottle.tar.gz');await mkdir(root,{recursive:true,mode:0o700});
let bytes;try{bytes=await readFile(process.argv[2]??bottle);}catch{}
if(!bytes){
 const auth=await fetch('https://ghcr.io/token?service=ghcr.io&scope=repository:homebrew/core/livekit:pull',{signal:AbortSignal.timeout(30000)});if(!auth.ok)throw Error('Official bottle authentication failed: '+auth.status);const {token}=await auth.json();const parts=[];
 for(let start=0;start<size;start+=4*1024*1024){const end=Math.min(size-1,start+4*1024*1024-1),response=await fetch('https://ghcr.io/v2/homebrew/core/livekit/blobs/sha256:'+sha+'?cloustra-range='+start,{headers:{Authorization:'Bearer '+token,Range:`bytes=${start}-${end}`},signal:AbortSignal.timeout(60000)}),part=Buffer.from(await response.arrayBuffer());
  if(response.status===200&&part.length===size){parts.splice(0,parts.length,part);break;}
  if(response.status!==206||response.headers.get('content-range')!==`bytes ${start}-${end}/${size}`||part.length!==end-start+1)throw Error('Incomplete official bottle range; no executable installed.');parts.push(part);
 }bytes=Buffer.concat(parts);
}
if(bytes.length!==size||createHash('sha256').update(bytes).digest('hex')!==sha)throw Error('Bottle integrity mismatch; no executable installed.');
await writeFile(bottle,bytes,{mode:0o600});const scratch=await mkdtemp(join(tmpdir(),'meeting-runtime-'));
try{const members=[`livekit/${version}/bin/livekit-server`,`livekit/${version}/LICENSE`,`livekit/${version}/NOTICE`];execFileSync('tar',['-xzf',bottle,'-C',scratch,...members]);const target=join(root,'livekit-server');await copyFile(join(scratch,members[0]),target+'.tmp');await chmod(target+'.tmp',0o700);await rename(target+'.tmp',target);await copyFile(join(scratch,members[1]),join(root,'LICENSE'));await copyFile(join(scratch,members[2]),join(root,'NOTICE'));const actual=execFileSync(target,['--version'],{encoding:'utf8'}).trim();if(!actual.includes(version))throw Error('Unexpected test runtime version');process.stdout.write(actual+'\n'+target+'\n');}finally{await rm(scratch,{recursive:true,force:true});}
