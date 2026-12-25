import {afterEach,expect,it} from 'vitest';
import express from 'express';
import {createServer} from 'node:http';
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,symlinkSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MspaceShares} from '../src/server/mspace-shares';
import {mspaceShareRoutes} from '../src/server/mspace-share-routes';
// The downloadable connector intentionally has no npm dependencies.
// @ts-ignore Standalone JavaScript entry.
import {Mirror,parseInvite} from '../public/mspace/agent.mjs';

const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();});
it('rejects insecure remote invitations and preserves a scoped host path',()=>{
 expect(()=>parseInvite('http://remote.example/mspace/?space=abc#key=x')).toThrow();
 const parsed=parseInvite('https://example.com/computers/11111111-1111-4111-8111-111111111111/mspace/?space=22222222-2222-4222-8222-222222222222#key='+'a'.repeat(64));
 expect(parsed.base).toBe('https://example.com/computers/11111111-1111-4111-8111-111111111111/mspace/');
});
it('syncs real files both ways, refuses stale local edits, and never uploads symlink targets or session records',async()=>{
 const root=mkdtempSync(join(tmpdir(),'mspace-mirror-')),data=join(root,'recipient');
 const store=new MspaceShares(join(root,'shared.sqlite')),share=store.create({title:'C source',permission:'edit',files:[{name:'main.c',bytes:Buffer.from('one')}]});
 const routers=mspaceShareRoutes({dataDir:root,projectRoot:process.cwd()});routers.close();
 store.close();
 // The router opens the same durable store used by the host.
 const host=new MspaceShares(join(root,'mspace-shares.sqlite')),invitation=host.create({title:'C source',permission:'edit',files:[{name:'main.c',bytes:Buffer.from('one')}]});
 let downloadGate:Promise<void>|undefined,downloadSeen:(()=>void)|undefined;
 const app=express();app.use(async(req,res,next)=>{
  // Match the existing preview gateway: ordinary Bearer auth is removed, and
  // callers must supply the exact Origin rather than relying on browser defaults.
  delete req.headers.authorization;if(req.headers.origin!==`http://${req.headers.host}`)return res.status(403).json({error:'来源不匹配'});
  if(req.method==='GET'&&req.path.includes('/files/')&&downloadGate){downloadSeen?.();await downloadGate;}next();
 });app.use('/mspace',routers.guests);app.use((error:any,_req:any,res:any,_next:any)=>res.status(error.status??500).json({error:error.message}));
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));routers.close();host.close();rmSync(root,{recursive:true,force:true});});
 const invite=`http://127.0.0.1:${(server.address() as {port:number}).port}/mspace/?space=${invitation.id}#key=${invitation.token}`;
 const mirror=new Mirror(parseInvite(invite),data);await mirror.sync();
 expect(readFileSync(join(mirror.filesDir,'main.c'),'utf8')).toBe('one');
 writeFileSync(join(mirror.filesDir,'main.c'),'two');await mirror.sync();
 const file=host.manifest(invitation.id,invitation.token).files[0];expect(host.read(invitation.id,invitation.token,file.id).bytes.toString()).toBe('two');
 host.write(invitation.id,invitation.token,file.id,2,Buffer.from('three'));await mirror.sync();expect(readFileSync(join(mirror.filesDir,'main.c'),'utf8')).toBe('three');
 let releaseDownload!:()=>void;downloadGate=new Promise<void>(resolve=>{releaseDownload=resolve;});const seen=new Promise<void>(resolve=>{downloadSeen=resolve;});
 host.write(invitation.id,invitation.token,file.id,3,Buffer.from('remote fourth'));const syncing=mirror.sync();await seen;
 writeFileSync(join(mirror.filesDir,'main.c'),'edit during download');releaseDownload();
 await expect(syncing).rejects.toThrow(/冲突/);expect(readFileSync(join(mirror.filesDir,'main.c'),'utf8')).toBe('edit during download');downloadGate=undefined;
 writeFileSync(join(mirror.filesDir,'main.c'),'remote fourth');await mirror.sync();
 writeFileSync(join(mirror.filesDir,'main.c'),'local edit');host.write(invitation.id,invitation.token,file.id,4,Buffer.from('remote edit'));
 await expect(mirror.sync()).rejects.toThrow(/冲突/);expect(readFileSync(join(mirror.filesDir,'main.c'),'utf8')).toBe('local edit');
 writeFileSync(join(mirror.filesDir,'main.c'),'remote edit');await mirror.sync();
 mkdirSync(join(mirror.filesDir,'output'));writeFileSync(join(mirror.filesDir,'output','result.txt'),'done');
 writeFileSync(join(data,'session.json'),'personal history');await mirror.sync();
 expect(host.manifest(invitation.id,invitation.token).files.map(file=>file.name)).toEqual(['main.c','output/result.txt']);
 const outside=join(root,'secret');writeFileSync(outside,'do not upload');symlinkSync(outside,join(mirror.filesDir,'escape.txt'));
 await expect(mirror.sync()).rejects.toThrow(/链接/);
 expect(host.manifest(invitation.id,invitation.token).files.some(file=>file.name==='escape.txt')).toBe(false);
 expect(existsSync(outside)).toBe(true);
});
