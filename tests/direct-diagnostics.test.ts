import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync,chmodSync,symlinkSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDiagnosedDirectWorker} from '../src/server/direct-diagnostics.js';
import type {DirectWorkerCallbacks,DirectWorkerTransport} from '../src/server/direct-worker-port.js';

const dirs:string[]=[];
afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
function fixture(enable=true){
 const dir=mkdtempSync(join(tmpdir(),'direct-diagnostic-'));dirs.push(dir);let now=Date.now();
 const config=join(dir,'direct-diagnostics.json'),log=join(dir,'direct-diagnostics.jsonl');
 if(enable)writeFileSync(config,JSON.stringify({enabledUntil:new Date(now+60000).toISOString()}),{mode:0o600});
 let incoming!:DirectWorkerCallbacks;let observation:{observeUntil?:number}|undefined;const delivered:unknown[]=[];
 const callbacks:DirectWorkerCallbacks={onFrame:(_id,_channel,frame)=>delivered.push(frame),onState:(_id,state)=>delivered.push(state),onExit:()=>{}};
 const candidate={candidate:'candidate:1 1 UDP 123 203.0.113.27 54321 typ srflx raddr 192.168.1.20 rport 43210',sdpMid:'0'};
 const implementation:DirectWorkerTransport={open:async()=>({answer:'private SDP and ice password'}),signal:async()=>({candidates:[candidate],complete:true}),send:async()=>{},closePeer:()=>{},close:async()=>{}};
 const worker=createDiagnosedDirectWorker(dir,callbacks,(c,options)=>{incoming=c;observation=options;return implementation;},()=>now);
 return {dir,config,log,worker,implementation,delivered,incoming:()=>incoming,observation:()=>observation,advance:()=>{now+=60001;},candidate};
}
it('opts native observation in only for a valid local window and records only allowed counters',()=>{
 const f=fixture();expect(f.observation()?.observeUntil).toBeGreaterThan(Date.now());
 const counters={checksSent:3,knownPeerChecksSent:0,requestsReceived:0,responsesSent:0,peerResponsesReceived:0,serverResponsesReceived:1,verificationFailures:0,sendFailures:0};
 f.incoming().onIceObservation?.({activePeers:1,counters});
 const before=readFileSync(f.log,'utf8');expect(JSON.parse(before).counters).toEqual(counters);
 f.incoming().onIceObservation?.({activePeers:1,counters:{...counters,raw:'secret-address'}} as any);
 expect(readFileSync(f.log,'utf8')).toBe(before);
 f.advance();f.incoming().onIceObservation?.({activePeers:1,counters});expect(readFileSync(f.log,'utf8')).toBe(before);
 expect(fixture(false).observation()?.observeUntil).toBeUndefined();
});
it('records the failed connection stage without persisting credentials, addresses, peer IDs or payloads',async()=>{
 const f=fixture();
 const open={peerId:'private-peer-id',offer:'private offer and ICE credentials',stunServers:['stun:private-server:3478']};
 expect(await f.worker.open(open)).toEqual({answer:'private SDP and ice password'});
 const reply=await f.worker.signal(open.peerId,[f.candidate]);expect(reply.candidates).toEqual([f.candidate]);
 f.incoming().onState(open.peerId,'connecting');
 f.incoming().onFrame(open.peerId,'data','private document');
 await f.worker.send(open.peerId,'control',JSON.stringify({type:'authorize',grant:'private grant'}));
 f.incoming().onState(open.peerId,'closed',{reason:'native-error'});
 expect(f.delivered).toEqual(['connecting','private document','closed']);
 expect(existsSync(f.log)).toBe(true);
 const text=readFileSync(f.log,'utf8'),rows=text.trim().split('\n').map(line=>JSON.parse(line));
 expect(rows.some(r=>r.event==='state'&&r.state==='connecting')).toBe(true);
 expect(rows.some(r=>r.event==='state'&&r.reason==='native-error')).toBe(true);
 expect(rows.find(r=>r.event==='signal')?.remote.types.srflx).toBe(1);
 expect(rows.find(r=>r.event==='control-out')?.control).toBe('authorize');
 for(const secret of ['private','203.0.113.27','192.168.1.20','54321','43210'])expect(text).not.toContain(secret);
 expect(statSync(f.log).mode&0o777).toBe(0o600);
});
it('stays off without explicit configuration and stops recording at expiry',async()=>{
 const disabled=fixture(false);await disabled.worker.open({peerId:'x',offer:'x',stunServers:[]});expect(existsSync(disabled.log)).toBe(false);
 const f=fixture();await f.worker.open({peerId:'x',offer:'x',stunServers:[]});expect(existsSync(f.log)).toBe(true);const before=readFileSync(f.log,'utf8');f.advance();await f.worker.signal('x',[]);expect(readFileSync(f.log,'utf8')).toBe(before);
});
it('does not alter transport failures or follow an unsafe log destination',async()=>{
 const f=fixture();const target=join(f.dir,'untouched');writeFileSync(target,'keep');symlinkSync(target,f.log);
 const failure=new Error('private native failure');f.implementation.open=async()=>{throw failure;};
 await expect(f.worker.open({peerId:'x',offer:'x',stunServers:[]})).rejects.toBe(failure);
 expect(readFileSync(target,'utf8')).toBe('keep');
});
it('rejects unsafe configuration and bounds the total diagnostic output',async()=>{
 const unsafe=fixture();chmodSync(unsafe.config,0o644);await unsafe.worker.open({peerId:'x',offer:'x',stunServers:[]});expect(existsSync(unsafe.log)).toBe(false);
 const f=fixture();await f.worker.open({peerId:'x',offer:'x',stunServers:[]});for(let i=0;i<1200;i++)f.incoming().onState('x','connecting');
 expect(existsSync(f.log)).toBe(true);expect(statSync(f.log).size).toBeLessThanOrEqual(256*1024);expect(readFileSync(f.log,'utf8').trim().split('\n').length).toBeLessThanOrEqual(512);
});
