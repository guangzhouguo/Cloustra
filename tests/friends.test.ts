import {afterEach,expect,it,vi} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm,mkdir,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import express from 'express';
import {FriendsService} from '../src/server/friends/service.js';
import {friendRoutes} from '../src/server/friends/routes.js';
import type {RuntimeCallbacks,SponsoredRuntime} from '../src/server/sponsored-codex.js';
const cleanup:Array<()=>Promise<unknown>>=[];
afterEach(async()=>{vi.restoreAllMocks();for(const close of cleanup.splice(0).reverse())await close();});
async function host(name:string,factory?:(callbacks:RuntimeCallbacks)=>Promise<SponsoredRuntime>){
 const directory=await mkdtemp(join(tmpdir(),'butler-friends-'));cleanup.push(()=>rm(directory,{recursive:true,force:true}));
 const service=new FriendsService({directory,name,projectRoot:process.cwd(),factory});cleanup.push(()=>service.close());
 const app=express();app.use('/friend-link',(req,res,next)=>{if(req.method==='POST'&&req.headers.origin!=='http://'+req.headers.host)return res.status(403).json({error:'Origin required'});next();},friendRoutes(service).peer);
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));});
 return {service,directory,base:`http://127.0.0.1:${(server.address() as {port:number}).port}`};
}
async function pair(){const a=await host('MacBook'),b=await host('Mac mini');const invite=a.service.invite(a.base);await b.service.connect(invite,b.base);return {a,b,aid:a.service.view().self.id,bid:b.service.view().self.id,invite};}
it('keeps a reusable contact card and permanent friendships independently of operation grants',async()=>{
 const a=await host('Mac mini'),b=await host('笔记本'),c=await host('另一台电脑');
 const card=a.service.contactCard(a.base);expect(a.service.contactCard(a.base)).toBe(card);
 vi.spyOn(Date,'now').mockReturnValue(Date.now()+500*86400000);
 await b.service.connect(card,b.base);await c.service.connect(card,c.base);
 expect(a.service.view().friends).toHaveLength(2);
 expect(a.service.view().friends.every(peer=>!peer.grant.files&&!peer.grant.commands)).toBe(true);
 await b.service.connect(card,b.base);expect(a.service.view().friends).toHaveLength(2);
 const updated=a.service.contactCard(a.base,true);expect(updated).not.toBe(card);
 const d=await host('新的电脑');await expect(d.service.connect(card,d.base)).rejects.toThrow();
 await d.service.connect(updated,d.base);expect(a.service.view().friends).toHaveLength(3);
 await a.service.grant(b.service.self.id,{root:a.directory,files:true,commands:false});
 await a.service.grant(b.service.self.id,{root:a.directory,files:false,commands:false});
 await b.service.message(a.service.self.id,randomUUID(),'暂停协作后仍然是好友');
 expect(a.service.view().messages[0].text).toBe('暂停协作后仍然是好友');
 await a.service.close();const restored=new FriendsService({directory:a.directory,name:'restored',projectRoot:process.cwd()});cleanup.push(()=>restored.close());
 expect(restored.contactCard(a.base)).toBe(updated);expect(restored.view().friends).toHaveLength(3);
});
it('pairs two hosts and persists one message on each side without exposing credentials',async()=>{
 const {a,b,aid,bid,invite}=await pair();expect(a.service.view().friends[0]).toMatchObject({id:bid,name:'Mac mini',grant:{files:false,commands:false}});
 const id=randomUUID();await a.service.message(bid,id,'你好，帮我看文档');await a.service.message(bid,id,'你好，帮我看文档');
 expect(a.service.view().messages).toHaveLength(1);expect(b.service.view().messages).toHaveLength(1);expect(b.service.view().messages[0]).toMatchObject({peerId:aid,text:'你好，帮我看文档',direction:'incoming'});
 await expect(a.service.message(bid,id,'changed')).rejects.toThrow();
 const publicState=JSON.stringify(a.service.view());expect(publicState).not.toContain(JSON.parse(invite).token);expect(publicState).not.toMatch(/inKey|outKey|tokenHash/);
 await a.service.close();const restored=new FriendsService({directory:a.directory,name:'unused',projectRoot:process.cwd()});cleanup.push(()=>restored.close());expect(restored.view().messages).toHaveLength(1);expect(restored.view().self.id).toBe(aid);
});
it('executes only granted task-bound tools, preserves both receipts and protects concurrent file edits',async()=>{
 const {a,b,aid,bid}=await pair(),folder=join(b.directory,'files');await mkdir(folder);await writeFile(join(folder,'hello.txt'),'before');
 const taskId=randomUUID(),source={kind:'session' as const,id:'private-session-id',title:'Private research'};
 await expect(a.service.beginTask(bid,taskId,source,'修改 hello.txt')).rejects.toThrow();
 await b.service.grant(aid,{root:folder,files:true,commands:false});const fresh=randomUUID();await a.service.beginTask(bid,fresh,source,'修改 hello.txt');
 const result=await a.service.tool(bid,fresh,randomUUID(),'recipient_files',{operation:'read',path:'hello.txt'});expect(result.success).toBe(true);const file=JSON.parse(result.contentItems[0].text);
 const callId=randomUUID(),args={operation:'write',path:'hello.txt',text:'after',expectedHash:file.sha256};
 expect((await a.service.tool(bid,fresh,callId,'recipient_files',args)).success).toBe(true);
 expect((await a.service.tool(bid,fresh,callId,'recipient_files',args)).success).toBe(true);
 expect((await a.service.tool(bid,fresh,randomUUID(),'recipient_files',{...args,text:'stale'})).success).toBe(false);
 expect(await readFile(join(folder,'hello.txt'),'utf8')).toBe('after');
 await expect(a.service.tool(bid,randomUUID(),randomUUID(),'recipient_files',{operation:'list',path:''})).rejects.toThrow();
 const remote=b.service.view().tasks.find(t=>t.id===fresh)!;expect(remote.events.some(e=>e.type==='result')).toBe(true);expect(JSON.stringify(remote)).not.toContain('private-session-id');expect(JSON.stringify(remote)).not.toContain('Private research');
 await b.service.grant(aid,{root:folder,files:false,commands:false});await expect(a.service.tool(bid,fresh,randomUUID(),'recipient_files',{operation:'list',path:''})).rejects.toThrow();
});
it('runs the local agent through the peer and returns actual results to the original source',async()=>{
 const a=await host('A',async cb=>({start:async()=>{},stop:async()=>{},close:async()=>{},text:async()=>{const r=await cb.execute('recipient_files',{operation:'list',path:''});cb.onEvent({type:'delta',id:'answer',text:r.success?'已读取目录':'读取失败'});cb.onEvent({type:'complete',status:r.success?'completed':'failed'});}})),b=await host('B');
 await b.service.connect(a.service.invite(a.base),b.base);const aid=a.service.self.id,bid=b.service.self.id,folder=join(b.directory,'files');await mkdir(folder);await b.service.grant(aid,{root:folder,files:true,commands:false});
 const id=randomUUID();await a.service.startTask(bid,id,{kind:'dm',id:bid,title:'好友私信'},'查看目录');
 await expect.poll(()=>a.service.view().tasks.find(t=>t.id===id)?.status).toBe('completed');
 expect(b.service.view().tasks.find(t=>t.id===id)?.status).toBe('completed');expect(a.service.view().tasks[0].events.some(e=>e.type==='assistant'&&e.text==='已读取目录')).toBe(true);
});
it('revoking a grant cancels a running command and retains the execution receipt',async()=>{
 const {a,b,aid,bid}=await pair(),folder=join(b.directory,'files');await mkdir(folder);await b.service.grant(aid,{root:folder,files:true,commands:true});const id=randomUUID();await a.service.beginTask(bid,id,{kind:'dm',id:bid,title:'DM'},'等待');
 const result=a.service.tool(bid,id,randomUUID(),'recipient_command',{executable:process.execPath,args:['-e','setTimeout(()=>{},60000)'],reason:'test stop'});
 await expect.poll(()=>b.service.view().tasks[0].events.some(e=>e.type==='tool')).toBe(true);await b.service.grant(aid,{root:folder,files:false,commands:false});expect((await result).success).toBe(false);expect(b.service.view().tasks[0].events.some(e=>e.type==='result')).toBe(true);
 await a.service['finishRemote'](id,'completed');expect(b.service.view().tasks[0].status).toBe('stopped');expect(a.service.view().tasks[0].status).toBe('stopped');
});
it('rejects invalid credentials, reused invitations from another host and insecure addresses',async()=>{
 const {a,invite}=await pair(),c=await host('Other');await expect(c.service.connect(invite,c.base)).rejects.toThrow();
 expect((await fetch(a.base+'/friend-link/rpc/message',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer invalid'},body:JSON.stringify({id:randomUUID(),text:'bad'})})).status).toBe(403);
 expect(()=>a.service.invite('http://example.com')).toThrow();expect(()=>a.service.invite('https://example.com/?secret=x')).toThrow();
});
it('replaying an old finish never cancels a newer task',async()=>{
 const {a,b,aid,bid}=await pair(),folder=join(b.directory,'files');await mkdir(folder);await b.service.grant(aid,{root:folder,files:true,commands:true});
 const source={kind:'dm' as const,id:bid,title:'DM'},old=randomUUID(),current=randomUUID();await a.service.beginTask(bid,old,source,'旧任务');await a.service['finishRemote'](old,'completed');await a.service.beginTask(bid,current,source,'新任务');
 const result=a.service.tool(bid,current,randomUUID(),'recipient_command',{executable:process.execPath,args:['-e','setTimeout(()=>console.log("completed"),500)'],reason:'new task'});await expect.poll(()=>b.service.view().tasks.find(t=>t.id===current)?.events.some(e=>e.type==='tool')).toBe(true);
 await a.service['finishRemote'](old,'completed');expect((await result).success).toBe(true);
});
it.each([false,true])('does not equate a model completion with successful execution (failed tool %s)',async failed=>{
 const a=await host('A',async cb=>({start:async()=>{},stop:async()=>{},close:async()=>{},text:async()=>{if(failed)await cb.execute('recipient_files',{operation:'read',path:'missing.txt'});cb.onEvent({type:'delta',id:'answer',text:'done'});cb.onEvent({type:'complete',status:'completed'});}})),b=await host('B');await b.service.connect(a.service.invite(a.base),b.base);const folder=join(b.directory,'files');await mkdir(folder);await b.service.grant(a.service.self.id,{root:folder,files:true,commands:false});const id=randomUUID();await a.service.startTask(b.service.self.id,id,{kind:'dm',id:b.service.self.id,title:'DM'},'修改文件');
 await expect.poll(()=>a.service.view().tasks[0].status).not.toBe('running');expect(a.service.view().tasks[0].status).toBe(failed?'review':'answered');expect(b.service.view().tasks[0].status).toBe(failed?'review':'answered');
});
it('blocks further tools after a response is lost following an executed side effect',async()=>{
 const a=await host('A',async cb=>({start:async()=>{},stop:async()=>{},close:async()=>{},text:async()=>{const args={executable:process.execPath,args:['-e','require("node:fs").appendFileSync("marker.txt","x")'],reason:'append once'};await cb.execute('recipient_command',args);await cb.execute('recipient_command',args);cb.onEvent({type:'complete',status:'completed'});}})),b=await host('B');await b.service.connect(a.service.invite(a.base),b.base);const folder=join(b.directory,'files');await mkdir(folder);await b.service.grant(a.service.self.id,{root:folder,files:true,commands:true});
 const post=a.service['post'].bind(a.service);let lost=false;a.service['post']=async(...args:Parameters<typeof post>)=>{const result=await post(...args);if(args[1]==='rpc/tool'&&!lost){lost=true;throw Object.assign(Error('lost receipt'),{status:502});}return result;};
 await a.service.startTask(b.service.self.id,randomUUID(),{kind:'dm',id:b.service.self.id,title:'DM'},'追加一次');await expect.poll(()=>a.service.view().tasks[0].status).not.toBe('running');expect(await readFile(join(folder,'marker.txt'),'utf8')).toBe('x');expect(a.service.view().tasks[0].status).toBe('unknown');
});
