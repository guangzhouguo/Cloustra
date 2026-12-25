import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {DIRECT_VERSION} from '../src/shared/direct-protocol';
import {BUSINESS_VERSION} from '../src/shared/direct-business-protocol';
const native=vi.hoisted(()=>({peers:[] as any[],logger:undefined as ((level:string,message:string)=>void)|undefined}));
vi.mock('node-datachannel',()=>({initLogger(_level:string,callback:(level:string,message:string)=>void){native.logger=callback;},preload(){},cleanup(){},PeerConnection:class {
 channels:any[]=[];description?:Function;closed=false;change?:Function;current='connecting';
 constructor(){native.peers.push(this);}
 createDataChannel(){const channel={open:undefined as Function|undefined,close(){},bufferedAmount(){return 0;},maxMessageSize(){return 16384;},setBufferedAmountLowThreshold(){},onOpen(fn:Function){this.open=fn;},onClosed(){},onError(){},onBufferedAmountLow(){},onMessage(){}};this.channels.push(channel);return channel;}
 onDataChannel(){}onTrack(){}onStateChange(fn:Function){this.change=fn;}onLocalCandidate(){}onGatheringStateChange(){}onLocalDescription(fn:Function){this.description=fn;}
 iceState(){throw Error('diagnostic accessor unavailable');}gatheringState(){return 'complete';}
 setRemoteDescription(){}setLocalDescription(){this.description?.('v=0\r\n','answer');}state(){return this.current;}getSelectedCandidatePair(){return {local:{type:'host'},remote:{type:'srflx'}};}close(){this.closed=true;}
}}));
const turn=async()=>{for(let i=0;i<24;i++)await Promise.resolve();};
it('preserves the final capped observation with stalled diagnostic IPC while business states continue',async()=>{
 vi.useFakeTimers();vi.resetModules();native.peers=[];const sent:any[]=[],handlers=new Map<string,Function>();
 const previousSend=process.send,previousConnected=process.connected,previousWindow=process.env.MAC_BUTLER_ICE_OBSERVE_UNTIL;
 process.env.MAC_BUTLER_ICE_OBSERVE_UNTIL=String(Date.now()+10000);process.argv.push('--direct-worker');
 process.send=((message:any,callback?:Function)=>{sent.push(message);if(message.type==='ice-observation')return false;callback?.(null);return true;}) as typeof process.send;process.connected=true;
 const on=vi.spyOn(process,'on').mockImplementation(((name:string,fn:Function)=>{handlers.set(name,fn);return process;}) as typeof process.on);
 try{
  await import('../src/server/direct-worker');await turn();on.mockRestore();
  const id=randomUUID();handlers.get('message')!({type:'open',id:randomUUID(),peerId:id,offer:'v=0\r\n',stunServers:[]});await turn();
  for(let i=0;i<20010;i++)native.logger?.('Verbose','Received STUN Binding request');
  await vi.advanceTimersByTimeAsync(50);
  expect(sent.filter(s=>s.type==='ice-observation')).toMatchObject([{activePeers:1,counters:{requestsReceived:20000}}]);
  await vi.advanceTimersByTimeAsync(5000);expect(sent.filter(s=>s.type==='ice-observation')).toHaveLength(1);
  for(const c of native.peers[0].channels)c.open();
  expect(sent.at(-1)).toMatchObject({type:'state',details:{controlOpen:true,dataOpen:true}});expect(native.peers[0].closed).toBe(false);
 }finally{on.mockRestore();process.argv.pop();if(previousWindow===undefined)delete process.env.MAC_BUTLER_ICE_OBSERVE_UNTIL;else process.env.MAC_BUTLER_ICE_OBSERVE_UNTIL=previousWindow;if(previousSend)process.send=previousSend;else delete process.send;if(previousConnected===undefined)delete (process as any).connected;else process.connected=previousConnected;vi.clearAllTimers();vi.useRealTimers();}
});
it.each([DIRECT_VERSION,BUSINESS_VERSION])('native %s closes unopened channels at 40 seconds and cancels that deadline after all open',async version=>{
 vi.useFakeTimers();vi.resetModules();native.peers=[];const sent:any[]=[],handlers=new Map<string,Function>();
 const previousSend=process.send,previousConnected=process.connected;process.argv.push('--direct-worker');
 process.send=((message:any,callback?:Function)=>{sent.push(message);callback?.(null);return true;}) as typeof process.send;process.connected=true;
 const on=vi.spyOn(process,'on').mockImplementation(((name:string,fn:Function)=>{handlers.set(name,fn);return process;}) as typeof process.on);
 try{
  await import('../src/server/direct-worker');await turn();on.mockRestore();
  const open=(peerId:string)=>handlers.get('message')!({type:'open',id:randomUUID(),peerId,offer:'v=0\r\n',stunServers:[],...(version===BUSINESS_VERSION?{version,maxFrameBytes:16384}:{})});
  const first=randomUUID();open(first);await turn();await vi.advanceTimersByTimeAsync(39999);expect(native.peers[0].closed).toBe(false);expect(sent.filter(s=>s.type==='state'&&s.state==='closed')).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);expect(native.peers[0].closed).toBe(true);expect(sent.at(-1)).toMatchObject({type:'state',peerId:first,state:'closed',details:{reason:'timeout'}});
  const second=randomUUID();open(second);await turn();await vi.advanceTimersByTimeAsync(39000);for(const c of native.peers[1].channels)c.open();await vi.advanceTimersByTimeAsync(2000);expect(native.peers[1].closed).toBe(false);handlers.get('message')!({type:'closePeer',peerId:second});expect(native.peers[1].closed).toBe(true);
 }finally{on.mockRestore();process.argv.pop();if(previousSend)process.send=previousSend;else delete process.send;if(previousConnected===undefined)delete (process as any).connected;else process.connected=previousConnected;vi.clearAllTimers();vi.useRealTimers();}
});

it.each([DIRECT_VERSION,BUSINESS_VERSION])('native %s preserves a disconnected peer for exactly three seconds and resumes without extending the deadline',async version=>{
 vi.useFakeTimers();vi.resetModules();native.peers=[];const sent:any[]=[],handlers=new Map<string,Function>();const previousSend=process.send,previousConnected=process.connected;process.argv.push('--direct-worker');process.send=((message:any,callback?:Function)=>{sent.push(message);callback?.(null);return true;}) as typeof process.send;process.connected=true;
 const on=vi.spyOn(process,'on').mockImplementation(((name:string,fn:Function)=>{handlers.set(name,fn);return process;}) as typeof process.on);
 try{await import('../src/server/direct-worker');await turn();on.mockRestore();const id=randomUUID();handlers.get('message')!({type:'open',id:randomUUID(),peerId:id,offer:'v=0\r\n',stunServers:[],...(version===BUSINESS_VERSION?{version,maxFrameBytes:16384}:{})});await turn();const p=native.peers[0];p.iceState=()=>'checking';p.gatheringState=()=>'in-progress';for(const c of p.channels)c.open();const change=(state:string)=>{p.current=state;p.change(state);};
 change('disconnected');expect(p.closed).toBe(false);expect(sent.at(-1)).toMatchObject({type:'state',state:'disconnected',details:{iceState:'checking',gatheringState:'gathering'}});await vi.advanceTimersByTimeAsync(2999);p.gatheringState=()=>'unexpected-native-state';change('connected');expect(sent.at(-1).details).not.toHaveProperty('gatheringState');await vi.advanceTimersByTimeAsync(2);expect(p.closed).toBe(false);change('disconnected');await vi.advanceTimersByTimeAsync(2000);change('disconnected');await vi.advanceTimersByTimeAsync(999);expect(p.closed).toBe(false);await vi.advanceTimersByTimeAsync(1);expect(p.closed).toBe(true);expect(sent.filter(s=>s.type==='state'&&s.state==='closed')).toHaveLength(1);
 }finally{on.mockRestore();process.argv.pop();if(previousSend)process.send=previousSend;else delete process.send;if(previousConnected===undefined)delete (process as any).connected;else process.connected=previousConnected;vi.clearAllTimers();vi.useRealTimers();}
});
