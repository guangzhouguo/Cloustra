import {afterEach,expect,it,vi} from 'vitest';
import {createServer,type Server} from 'node:http';
import {mkdtemp,mkdir,rm,writeFile,readFile,readdir,symlink,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {HttpSyncPeer} from '../src/server/file-sync-peer';
import {DesktopFileSync} from '../src/server/desktop-file-sync';
import {FileSyncManager} from '../src/server/file-sync-manager';
import {isAllowedPublicRequest} from '../src/server/public-policy';
import type {SyncBinding} from '../src/shared/file-sync';
const clean:Array<()=>Promise<void>>=[];afterEach(async()=>{for(const close of clean.splice(0).reverse())await close();});
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'sync-http-'));const store=new Store(join(root,'state.sqlite'));
 const app=createApp({store,dataDir:root,projectRoot:root,token:'sync-fixture',adapter:new CodexAdapter({codexHome:join(root,'empty')}),credentialConfigured:false,runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));const home=`http://127.0.0.1:${(server.address() as {port:number}).port}/`,credentials={cookie:'',csrfToken:'sync-fixture'};
 clean.push(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));await app.locals.closeUploadTransfers();store.close();await rm(root,{recursive:true,force:true});});
 async function client(name:string,rootId?:string,mode:'backup'|'two-way'='two-way',request:typeof fetch=fetch){const directory=join(root,name),state=join(root,name+'-state');await mkdir(directory);const binding=await HttpSyncPeer.create(home,credentials,{requestId:randomUUID(),deviceId:randomUUID(),name,mode,platform:'linux',source:'folder',rootId});const peer=new HttpSyncPeer(home,credentials,binding.id,request);return {directory,state,binding,peer,agent:new DesktopFileSync(directory,state,peer)};}
 return {root,home,credentials,app,client};
}
it('keeps a denied source paused across timers and restarts until explicit resume',async()=>{
 const f=await fixture(),source=join(f.root,'blocked'),id=randomUUID();
 await mkdir(source);
 let manager=new FileSyncManager(f.root);
 const run=vi.spyOn(DesktopFileSync.prototype,'runOnce').mockRejectedValueOnce(Object.assign(Error('denied'),{code:'EACCES'}));
 clean.push(async()=>{run.mockRestore();await manager.close();});
 await manager.create({requestId:id,name:'资料',sourcePath:source,source:'folder',mode:'backup',remoteUrl:f.home,targetName:'测试主机',credentials:f.credentials});
 await manager.run(id);
 expect(manager.list().tasks[0]).toMatchObject({paused:true,state:'paused',error:expect.stringContaining('权限')});
 await manager.close();manager=new FileSyncManager(f.root);
 await manager.run(id);expect(run).toHaveBeenCalledTimes(1);
 await manager.update(id,{paused:false,requestId:randomUUID()});await manager.run(id);
 expect(run).toHaveBeenCalledTimes(2);
 expect(manager.list().tasks[0]).toMatchObject({paused:false,state:'idle',error:null});
});
it('syncs two real directories through HTTP, preserves concurrent edits and recycles propagated deletes',async()=>{
 const f=await fixture(),a=await f.client('电脑A');await writeFile(join(a.directory,'计划.txt'),'初稿');expect((await a.agent.runOnce()).uploaded).toBe(1);
 const b=await f.client('电脑B',a.binding.rootId);expect((await b.agent.runOnce()).downloaded).toBe(1);expect(await readFile(join(b.directory,'计划.txt'),'utf8')).toBe('初稿');
 await writeFile(join(b.directory,'计划.txt'),'B 修改');await b.agent.runOnce();await writeFile(join(a.directory,'计划.txt'),'A 修改');expect((await a.agent.runOnce()).conflicts).toBe(1);await a.agent.runOnce();expect(await readFile(join(a.directory,'计划.txt'),'utf8')).toBe('B 修改');
 const conflict=(await readdir(a.directory)).find(name=>name.includes('冲突副本'))!;expect(await readFile(join(a.directory,conflict),'utf8')).toBe('A 修改');
 await rm(join(a.directory,'计划.txt'));await a.agent.runOnce();await b.agent.runOnce();await expect(readFile(join(b.directory,'计划.txt'))).rejects.toMatchObject({code:'ENOENT'});expect((await readdir(join(b.directory,'.cloustra-sync','recycle'))).length).toBeGreaterThan(0);
 expect(isAllowedPublicRequest('PUT',`/api/files/sync/bindings/${a.binding.id}/uploads/${randomUUID()}/blocks/0`)).toBe(true);expect(isAllowedPublicRequest('POST','/api/files/sync/local-tasks')).toBe(false);
});
it('recovers a committed but lost reply after client restart without duplicating or deleting the uploaded file',async()=>{
 const f=await fixture();let lose=true;
 const flaky:typeof fetch=async(input,init)=>{const result=await fetch(input,init);if(lose&&String(input).endsWith('/commit')&&result.ok){lose=false;throw Error('simulated lost reply');}return result;};
 const a=await f.client('离线电脑',undefined,'two-way',flaky);await writeFile(join(a.directory,'离线.txt'),'恢复正文');await expect(a.agent.runOnce()).rejects.toThrow('simulated lost reply');
 const restarted=new DesktopFileSync(a.directory,a.state,new HttpSyncPeer(f.home,f.credentials,a.binding.id));await restarted.runOnce();expect(await readFile(join(a.directory,'离线.txt'),'utf8')).toBe('恢复正文');const snapshot=await a.peer.snapshot();expect(snapshot.files.filter(f=>f.kind==='file')).toHaveLength(1);expect((await f.app.locals.hostLibrary.history(snapshot.files[0].id)).items).toHaveLength(1);
});
it('keeps source deletions in backup mode and refuses recovery-directory symlinks',async()=>{
 const f=await fixture(),a=await f.client('备份电脑',undefined,'backup');await writeFile(join(a.directory,'照片.jpg'),'synthetic photo');await a.agent.runOnce();await rm(join(a.directory,'照片.jpg'));await a.agent.runOnce();expect((await a.peer.snapshot()).files.filter(f=>f.kind==='file')).toHaveLength(1);
 const b=await f.client('安全目录',undefined,'two-way');await writeFile(join(b.directory,'文档.txt'),'源');await b.agent.runOnce();const receiver=await f.client('接收目录',b.binding.rootId),outside=join(f.root,'outside');await mkdir(outside);await symlink(outside,join(receiver.directory,'.cloustra-sync'));await expect(receiver.agent.runOnce()).rejects.toThrow('链接');expect(await readdir(outside)).toEqual([]);
});
it('preserves local content when host catalog loss has no confirmed removal record',async()=>{
 const f=await fixture(),a=await f.client('恢复电脑');await writeFile(join(a.directory,'唯一副本.txt'),'不能被空列表删除');await a.agent.runOnce();const original=(await a.peer.snapshot()).files.find(f=>f.kind==='file')!;
 const db=new DatabaseSync(join(f.root,'file-center','catalog.sqlite'));try{db.prepare('DELETE FROM entries WHERE id=?').run(original.id);}finally{db.close();}
 const restarted=new DesktopFileSync(a.directory,a.state,a.peer);await restarted.runOnce();expect(await readFile(join(a.directory,'唯一副本.txt'),'utf8')).toBe('不能被空列表删除');expect((await a.peer.snapshot()).files.filter(f=>f.kind==='file')).toHaveLength(1);
});
it('does not propagate an empty replacement source after a restart',async()=>{
 const f=await fixture(),a=await f.client('移动硬盘');await writeFile(join(a.directory,'资料.txt'),'已备份内容');await a.agent.runOnce();
 await rename(a.directory,a.directory+'-offline');await mkdir(a.directory);
 const restarted=new DesktopFileSync(a.directory,a.state,a.peer);await expect(restarted.runOnce()).rejects.toThrow('来源被替换');expect((await a.peer.snapshot()).files.filter(f=>f.kind==='file')).toHaveLength(1);
});
