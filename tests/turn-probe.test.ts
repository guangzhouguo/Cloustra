import {chmodSync, existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {afterEach, expect, it, vi} from 'vitest';
import {readPrivateConfig, supervise, validateConfig, verifyEvidence} from '../scripts/lib/turn-probe.js';

const now = 1_800_000_000;
const config = () => ({iceServers:[{urls:['turn:relay.example:3479?transport=udp','turn:relay.example:3479?transport=tcp'],username:'private-user',credential:'private-secret'}],stunServers:['stun:stun.example:3478'],expiresAt:now+600});
const dirs: string[]=[];
afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
function directory(){const dir=mkdtempSync(join(tmpdir(),'relay-probe-test-'));dirs.push(dir);return dir;}

it('accepts only explicit short-lived TURN configuration and preserves both transports',()=>{
 expect(validateConfig(config(),now).iceServers[0].urls).toHaveLength(2);
 const ipv6=config();ipv6.iceServers[0].urls=['turn:[2001:db8::1]:3479?transport=udp'];ipv6.stunServers=['stun:[2001:db8::2]:3478'];
 expect(validateConfig(ipv6,now).stunServers).toEqual(['stun:[2001:db8::2]:3478']);
});
it.each([
 ['identical','turn:relay.example:3479?transport=udp','turn:relay.example:3479?transport=udp'],
 ['hostname case','turn:relay.example:3479?transport=udp','turn:RELAY.EXAMPLE:3479?transport=udp'],
 ['numeric port','turn:relay.example:3479?transport=udp','turn:relay.example:03479?transport=udp'],
 ['IPv6 spelling','turn:[2001:db8::1]:3479?transport=udp','turn:[2001:0DB8:0:0:0:0:0:1]:3479?transport=udp'],
] as const)('rejects %s duplicate TURN destinations across distinct credential entries',(_kind,first,second)=>{
 const value=config();value.iceServers[0].urls=[first];
 value.iceServers.push({urls:[second],username:'different-user',credential:'different-secret'});
 expect(()=>validateConfig(value,now)).toThrow(/^CONFIG_INVALID$/);
});
it('accepts distinct TURN transports across entries without replacing their credentials',()=>{
 const value=config();value.iceServers[0].urls=['turn:relay.example:3479?transport=udp'];
 value.iceServers.push({urls:['turn:relay.example:3479?transport=tcp'],username:'second-user',credential:'second-secret'});
 expect(validateConfig(value,now).iceServers[1]).toEqual({urls:['turn:relay.example:3479?transport=tcp'],username:'second-user',credential:'second-secret'});
});
it.each([
 ['expired',(c:any)=>{c.expiresAt=now;}],['too long',(c:any)=>{c.expiresAt=now+3601;}],
 ['missing credential',(c:any)=>{c.iceServers[0].credential='';}],
 ['userinfo',(c:any)=>{c.iceServers[0].urls=['turn:user:secret@relay.example:3479?transport=udp'];}],
 ['path',(c:any)=>{c.iceServers[0].urls=['turn:relay.example:3479/path?transport=udp'];}],
 ['implicit transport',(c:any)=>{c.iceServers[0].urls=['turn:relay.example:3479'];}],
 ['unknown query',(c:any)=>{c.iceServers[0].urls=['turn:relay.example:3479?transport=udp&secret=x'];}],
 ['unknown field',(c:any)=>{c.iceServers[0].businessApi='https://example.com';}],
 ['unknown root',(c:any)=>{c.extra=true;}],['empty TURN',(c:any)=>{c.iceServers=[];}],
 ['too many TURN',(c:any)=>{c.iceServers[0].urls=Array(5).fill(c.iceServers[0].urls[0]);}],
 ['invalid STUN',(c:any)=>{c.stunServers=['https://example.com'];}],
 ['invalid port',(c:any)=>{c.iceServers[0].urls=['turn:relay.example:99999?transport=tcp'];}],
] as const)('denies %s without reflecting secrets',(_name,mutate)=>{
 const value=config();mutate(value);
 expect(()=>validateConfig(value,now)).toThrow(/^CONFIG_INVALID$/);
});

it('loads only a bounded private regular file, denying relative paths, symlinks and broad permissions',async()=>{
 const dir=directory(),path=join(dir,'config.json');const value=config();value.expiresAt=Math.floor(Date.now()/1000)+600;
 writeFileSync(path,JSON.stringify(value),{mode:0o600});
 expect((await readPrivateConfig(path)).expiresAt).toBe(value.expiresAt);
 await expect(readPrivateConfig('relative.json')).rejects.toThrow('CONFIG_INVALID');
 symlinkSync(path,join(dir,'link.json'));await expect(readPrivateConfig(join(dir,'link.json'))).rejects.toThrow('CONFIG_INVALID');
 chmodSync(path,0o640);await expect(readPrivateConfig(path)).rejects.toThrow('CONFIG_INVALID');
 chmodSync(path,0o600);writeFileSync(path,' '.repeat(16385));await expect(readPrivateConfig(path)).rejects.toThrow('CONFIG_INVALID');
});
it('denies a private file belonging to a different invoking user',async()=>{
 const path=join(directory(),'config.json'),value=config();value.expiresAt=Math.floor(Date.now()/1000)+600;
 writeFileSync(path,JSON.stringify(value),{mode:0o600});
 const uid=process.getuid!();const spy=vi.spyOn(process,'getuid').mockReturnValue(uid+1);
 try{await expect(readPrivateConfig(path)).rejects.toThrow(/^CONFIG_INVALID$/);}finally{spy.mockRestore();}
});

const nonces=['a'.repeat(64),'b'.repeat(64),'c'.repeat(64)];
function evidence(){return {echoes:[...nonces],nativeEchoes:[...nonces],browser:{type:'relay',address:'203.0.113.8',port:51001,relayProtocol:'udp'},native:{type:'relay',address:'203.0.113.8',port:51001}};}
it('requires three independent nonce echoes and matching selected relay endpoints, emitting no address',()=>{
 expect(verifyEvidence(nonces,evidence())).toEqual({browserLocal:'relay',nativeRemote:'relay',family:'ipv4',relayProtocol:'udp'});
 const ipv6=evidence();ipv6.browser.address=ipv6.native.address='2001:db8::1';expect(verifyEvidence(nonces,ipv6).family).toBe('ipv6');
});
it.each(['browser-host','native-host','wrong-endpoint','duplicate','extra','oversize','wrong-nonce','native-missing'] as const)('rejects false relay/echo proof: %s',failure=>{
 const proof=evidence();
 if(failure==='browser-host')proof.browser.type='host';
 if(failure==='native-host')proof.native.type='host';
 if(failure==='wrong-endpoint')proof.native.port++;
 if(failure==='duplicate')proof.echoes[2]=proof.echoes[0];
 if(failure==='extra')proof.echoes.push(nonces[0]);
 if(failure==='oversize')proof.echoes[0]='x'.repeat(1025);
 if(failure==='wrong-nonce')proof.echoes[0]='d'.repeat(64);
 if(failure==='native-missing')proof.nativeEchoes.pop();
 expect(()=>verifyEvidence(nonces,proof)).toThrow(/^PROOF_INVALID$/);
});

it('kills a hung worker, rejects late completion, and never propagates child error text',async()=>{
 const dir=directory(),worker=join(dir,'hang.mjs'),marker=join(dir,'late');
 writeFileSync(worker,`import {writeFileSync} from 'node:fs'; process.on('message',()=>{console.error('private-secret turn:private');setTimeout(()=>{writeFileSync(${JSON.stringify(marker)},'bad');process.send({outcome:'verified'});},500);});`);
 const started=Date.now();expect(await supervise(pathToFileURL(worker),{},80)).toEqual({outcome:'failed',code:'TIMEOUT',echoes:0});
 expect(Date.now()-started).toBeLessThan(1000);
 await new Promise(resolve=>setTimeout(resolve,550));
 const {existsSync}=await import('node:fs');expect(existsSync(marker)).toBe(false);
});
it('denies untrusted worker results and sanitizes crashes',async()=>{
 const dir=directory(),worker=join(dir,'error.mjs');
 writeFileSync(worker,`process.on('message',()=>{process.send({outcome:'verified',echoes:3,address:'secret',credential:'secret'});});`);
 expect(await supervise(pathToFileURL(worker),{},500)).toEqual({outcome:'failed',code:'PROBE_FAILED',echoes:0});
 writeFileSync(worker,`throw Error('private-secret turn:secret');`);
 expect(await supervise(pathToFileURL(worker),{},500)).toEqual({outcome:'failed',code:'PROBE_FAILED',echoes:0});
});

it('CLI emits one generic config error with no private contents or stack',()=>{
 const path=join(directory(),'config.json');writeFileSync(path,JSON.stringify({...config(),expiresAt:1}),{mode:0o600});
 const result=spawnSync(process.execPath,['--import','tsx','scripts/probe-turn.ts','--config',path],{encoding:'utf8'});
 expect(result.status).toBe(1);expect(result.stderr).toBe('');
 expect(JSON.parse(result.stdout)).toEqual({scope:'desktop-synthetic',outcome:'failed',code:'CONFIG_INVALID',echoes:0});
 expect(result.stdout).not.toContain('private-');
});

it('actual isolated worker startup is bounded and cleans up on an unreachable relay',async()=>{
 const value=config();value.expiresAt=Math.floor(Date.now()/1000)+600;value.iceServers[0].urls=['turn:192.0.2.1:3479?transport=udp'];value.stunServers=[];
 const result=await supervise(new URL('../scripts/lib/turn-probe-worker.ts',import.meta.url),{config:value,server:value.iceServers[0],url:value.iceServers[0].urls[0]},700);
 expect(result).toEqual({outcome:'failed',code:'TIMEOUT',echoes:0});
},3000);

it('cancels an active worker, allowing its owned-resource cleanup and rejecting a late verified message',async()=>{
 const dir=directory(),worker=join(dir,'cancel.mjs'),clean=join(dir,'closed'),ready=join(dir,'ready');
 writeFileSync(worker,`import {writeFileSync} from 'node:fs'; process.on('SIGTERM',()=>{writeFileSync(${JSON.stringify(clean)},'closed');process.send({outcome:'verified',echoes:3,path:{browserLocal:'relay',nativeRemote:'relay',family:'ipv4',relayProtocol:'udp'}});process.exit(0);});process.on('message',()=>{writeFileSync(${JSON.stringify(ready)},'ready');setInterval(()=>{},1000);});`);
 const controller=new AbortController(),running=supervise(pathToFileURL(worker),{},5000,controller.signal);
 try{
  await expect.poll(()=>existsSync(ready),{timeout:4000}).toBe(true);controller.abort();
  const result=await running;
  expect(result).toEqual({outcome:'failed',code:'PROBE_FAILED',echoes:0});
  const {readFileSync}=await import('node:fs');expect(readFileSync(clean,'utf8')).toBe('closed');
 }finally{controller.abort();await running;}
},10000);

it('accepts a sanitized successful worker result only after clean exit',async()=>{
 const worker=join(directory(),'success.mjs');
 writeFileSync(worker,`process.on('message',()=>{process.send({outcome:'verified',echoes:3,path:{browserLocal:'relay',nativeRemote:'relay',family:'ipv4',relayProtocol:'tcp'}},()=>process.exit(0));});`);
 expect(await supervise(pathToFileURL(worker),{},1200)).toEqual({outcome:'verified',echoes:3,path:{browserLocal:'relay',nativeRemote:'relay',family:'ipv4',relayProtocol:'tcp'}});
});

it('reaps the explicitly owned browser process group even when its worker crashes',async()=>{
 const dir=directory(),worker=join(dir,'resource.mjs'),pidFile=join(dir,'pid');
 writeFileSync(worker,`import {spawn} from 'node:child_process';import {writeFileSync} from 'node:fs';process.on('message',()=>{const browser=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});writeFileSync(${JSON.stringify(pidFile)},String(browser.pid));process.send({type:'owned-browser',pid:browser.pid},()=>process.exit(1));});`);
 const {readFileSync}=await import('node:fs');let pid:number|undefined;
 try{
  expect(await supervise(pathToFileURL(worker),{},1200)).toEqual({outcome:'failed',code:'PROBE_FAILED',echoes:0});
  pid=Number(readFileSync(pidFile,'utf8'));
  await new Promise(resolve=>setTimeout(resolve,40));
  expect(()=>process.kill(pid!,0)).toThrow();
 }finally{if(pid)try{process.kill(-pid,'SIGKILL');}catch{}}
});
