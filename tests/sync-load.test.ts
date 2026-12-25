import {it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import type {WebSocket} from 'ws';
import {bindWorkspaceLive} from '../src/server/workspace-live-socket';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {FriendStore} from '../src/server/friends/store';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

it('lets 128 simultaneous long bodies take turns without losing a subscription to shared pressure',async()=>{
 const chunks:string[]=[],lost:string[]=[],done=new Set<string>();
 const socket=Object.assign(new EventEmitter(),{readyState:1,bufferedAmount:0,send(raw:string,cb?:()=>void){
  const frame=JSON.parse(raw);
  if(frame.type==='workspace.lost')lost.push(frame.id);
  if(frame.type!=='workspace.update')return;
  chunks.push(frame.id);if(frame.done)done.add(frame.id);
  this.bufferedAmount+=raw.length;
  setImmediate(()=>{this.bufferedAmount-=raw.length;cb?.();});
 }});
 bindWorkspaceLive(socket as unknown as WebSocket,{channel:'body',authorize:()=>({accessMode:'local',csrfToken:'t'}),
  nativeThread:id=>id,readDirectory:async()=>({type:'unchanged',cursor:'a'}),
  execute:async call=>({kind:'json',status:200,body:{cursor:'next',id:call.params.id,text:'x'.repeat(20000)}})});
 for(let i=0;i<128;i++)socket.emit('message',JSON.stringify({type:'workspace.watch',id:randomUUID(),target:{kind:'session',operation:'codex.sync',id:randomUUID(),limit:30},cursor:'old',csrfToken:'t'}),false);
 await vi.waitFor(()=>expect(done.size+lost.length).toBe(128));
 socket.emit('close');expect(lost).toEqual([]);expect(new Set(chunks.slice(0,128)).size).toBe(128);
});
it('notifies only committed read advances and changes to visible friend data',()=>{
 const dir=mkdtempSync(join(tmpdir(),'sync-view-')),ws=new WorkspaceStore(join(dir,'w.sqlite'));
 const changed=vi.fn(),friends=new FriendStore(dir,changed);
 try{
  const reads=vi.fn();ws.onReadsChange=reads;
  const patch={receipts:[{sessionId:randomUUID(),turnId:randomUUID(),ordinal:7}]};
  ws.mergeSessionReads(patch);ws.mergeSessionReads(patch);expect(reads).toHaveBeenCalledOnce();
  friends.put('invite','a',{});expect(changed).not.toHaveBeenCalled();
  friends.put('message','b',{});expect(changed).toHaveBeenCalledOnce();
 }finally{ws.close();friends.close();rmSync(dir,{recursive:true,force:true});}
});
it('shares only concurrent identical source reads and releases the result after failure',async()=>{
 const {shareSessionReads}=await import('../src/server/session-sync');
 const load=vi.fn(async (_app:string,_id:string,n:number)=>{if(!n)throw Error('offline');return {n};});
 const read=shareSessionReads(load);
 const [a,b]=await Promise.all([read('codex','a',10),read('codex','a',10),read('codex','b',10),read('codex','a',15)]);
 expect(load).toHaveBeenCalledTimes(3);expect(a).not.toBe(b);
 await read('codex','a',10);
 await expect(read('codex','a',0)).rejects.toThrow();
 await expect(read('codex','a',0)).rejects.toThrow();
 expect(load).toHaveBeenCalledTimes(6);
});
it('advertises and emits anonymous resource hints only on authorized state connections',()=>{
 for(const channel of ['body','control','state'] as const){
 const frames:any[]=[];let valid=true;
 const socket=Object.assign(new EventEmitter(),{readyState:1,send(raw:string){frames.push(JSON.parse(raw));}});
 const notify=bindWorkspaceLive(socket as unknown as WebSocket,{channel,authorize:()=>valid?{accessMode:'local',csrfToken:'t'}:null,
 nativeThread:id=>id,readDirectory:async()=>({type:'unchanged',cursor:'a'}),execute:async()=>({kind:'json',status:200,body:{}})});
 const hint={type:'workspace.resource',resource:'friends'} as const;
 notify(hint);valid=false;notify(hint);
 expect(!!frames[0].resources).toBe(channel==='state');expect(frames.slice(1)).toEqual(channel==='state'?[hint]:[]);
 }
});
