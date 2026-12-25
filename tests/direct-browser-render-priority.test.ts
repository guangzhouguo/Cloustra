import {it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {DirectBusinessManager} from '../src/server/direct-business-manager.js';
import {NativeDirectBusinessPeer} from '../src/client/direct-business-peer.js';
import {DirectBufferBudget} from '../src/shared/direct-frames.js';
import {BUSINESS_VERSION,encodeBusinessControl} from '../src/shared/direct-business-protocol.js';
import {splitBinary} from '../src/shared/direct-binary-frames.js';
const turn=async()=>{for(let i=0;i<150;i++)await Promise.resolve();};
it('delivers interaction acknowledgements while a browser frame response is blocked on bulk',async()=>{
 const epoch=randomUUID(),id=randomUUID(),budget=new DirectBufferBudget(),drops:string[]=[],failures:Error[]=[],channels:string[]=[];let release=()=>{},blocked=false;
 const peer=new NativeDirectBusinessPeer({signal:async()=>{},onFailure:e=>failures.push(e),onEvent:()=>{}}),client=peer as any;client.epoch=epoch;client.ready=client.authorized=true;
 const host=new DirectBusinessManager({execute:async(call)=>({kind:'json',status:200,body:call.operation==='chromeBrowser.render.frame'?{data:'x'.repeat(50000)}:{ack:true}})},{now:Date.now,invalidate(){},require:()=>({csrfToken:'fixture'}),renew:()=>Date.now()+300000,drop:peerId=>{drops.push(peerId);host.drop(peerId);},send:async(_id,channel,frame)=>{channels.push(channel);if(channel==='bulk'&&!blocked){blocked=true;await new Promise<void>(r=>release=r);}if(channel==='interaction')client.onInteraction(frame);if(channel==='bulk')client.onBulk(frame);}});
 host.attach({id,epoch,principal:{computerId:randomUUID(),sessionId:randomUUID(),origin:'https://phone.test',preview:false},grant:'g'.repeat(43),grantExpiresAt:Date.now()+12000,leaseExpiresAt:Date.now()+300000,createdAt:Date.now(),budget,abort:new AbortController(),maxFrameBytes:16384});host.state(id,true);
 await host.frame(id,'control',encodeBusinessControl({version:BUSINESS_VERSION,peerEpoch:epoch,type:'authorize',grant:'g'.repeat(43),maxFrameBytes:16384}));
 for(const channel of ['control','interaction','bulk'])client.queues.set(channel,{enqueue:async(frame:any)=>{void host.frame(id,channel as any,frame);},close(){}});
 const scope={tabId:randomUUID(),documentId:randomUUID(),leaseId:randomUUID(),viewId:randomUUID()};let result:unknown;
 try{const frame=peer.requestRemote({operation:'chromeBrowser.render.frame',params:{},query:{},body:{...scope,frameId:randomUUID(),offset:0}});void frame.catch(()=>{});await turn();expect(blocked).toBe(true);
  const input=peer.requestRemote({operation:'core.bootstrap',params:{},query:{}}).then(value=>{result=value;return value;});void input.catch(()=>{});await turn();expect(result).toMatchObject({body:{ack:true}});expect(channels).toContain('bulk');
  release();await frame;await input;expect(drops).toEqual([]);expect(failures).toEqual([]);await expect.poll(()=>budget.bufferedBytes).toBe(0);expect(client.budget.bufferedBytes).toBe(0);
 }finally{release();peer.close();host.drop(id);}
});
it('rejects a normal pending response forged into the browser bulk response lane',async()=>{
 const peer=new NativeDirectBusinessPeer({signal:async()=>{},onFailure:()=>{},onEvent:()=>{}}),client=peer as any;client.epoch=randomUUID();client.ready=client.authorized=true;for(const channel of ['control','interaction','bulk'])client.queues.set(channel,{enqueue:async()=>{},close(){}});
 const result=peer.requestRemote({operation:'core.bootstrap',params:{},query:{}});void result.catch(()=>{});await turn();
 try{const callId=[...client.pending.keys()][0],frames=splitBinary('json',99,new TextEncoder().encode(JSON.stringify({version:BUSINESS_VERSION,peerEpoch:client.epoch,callId,status:200,body:{forged:true}})));expect(()=>{for(const frame of frames)client.onBulk(frame);}).toThrow();}finally{peer.close();await result.catch(()=>{});}
});
