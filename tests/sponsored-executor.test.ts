import {afterEach,expect,test}from'vitest';import{mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,symlinkSync,linkSync,rmSync,openSync,closeSync,writeSync}from'node:fs';import{tmpdir}from'node:os';import{join}from'node:path';import{randomUUID}from'node:crypto';
// @ts-ignore Standalone downloadable connector has no npm dependencies.
import{LocalExecutor,parseSponsoredInvite,startSponsoredConnector}from'../public/agent-share/executor.mjs';
const cleanup:Array<()=>Promise<unknown>>=[];afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
function setup(){const dir=mkdtempSync(join(tmpdir(),'recipient-files-'));const root=join(dir,'files');mkdirSync(root);const executor=new LocalExecutor(root,join(dir,'private'));cleanup.push(async()=>{await executor.close();rmSync(dir,{recursive:true,force:true});});return {dir,root,executor};}
const call=(operation:string,path:string,extra={})=>({id:randomUUID(),tool:'recipient_files',args:{operation,path,...extra}});
const unpack=(r:any)=>JSON.parse(r.contentItems[0].text);
test('relative files are readable but traversal, hidden files, symbolic links and hardlinks are refused',async()=>{
 const {root,dir,executor:e}=setup();writeFileSync(join(root,'a.txt'),'hello');writeFileSync(join(dir,'secret'),'private');mkdirSync(join(root,'.hidden'));writeFileSync(join(root,'.hidden','x'),'hidden');symlinkSync(join(dir,'secret'),join(root,'linked'));linkSync(join(dir,'secret'),join(root,'hard'));
 expect(unpack(await e.run(call('read','a.txt'))).text).toBe('hello');for(const path of ['../secret','/etc/passwd','.hidden/x','linked','hard'])expect((await e.run(call('read',path))).success,path).toBe(false);
});
test('writes require approval, recheck revisions, retain backups and execute an idempotent receipt only once',async()=>{
 const {root,executor:e}=setup();writeFileSync(join(root,'a.txt'),'one');const before=unpack(await e.run(call('read','a.txt'))),edit=call('write','a.txt',{text:'two',expectedHash:before.sha256});
 const pending=e.run(edit);await expect.poll(()=>e.approvals().length).toBe(1);expect(readFileSync(join(root,'a.txt'),'utf8')).toBe('one');await e.approve(edit.id,true);expect((await pending).success).toBe(true);expect(readFileSync(join(root,'a.txt'),'utf8')).toBe('two');
 expect((await e.run(edit)).success).toBe(true);expect(e.backups()).toHaveLength(1);
 const stale=call('write','a.txt',{text:'lost',expectedHash:before.sha256}),waiting=e.run(stale);await e.approve(stale.id,true);expect((await waiting).success).toBe(false);expect(readFileSync(join(root,'a.txt'),'utf8')).toBe('two');
 const current=unpack(await e.run(call('read','a.txt'))),race=call('write','a.txt',{text:'agent',expectedHash:current.sha256}),racing=e.run(race);writeFileSync(join(root,'a.txt'),'manual');await e.approve(race.id,true);expect((await racing).success).toBe(false);expect(readFileSync(join(root,'a.txt'),'utf8')).toBe('manual');
});
test('commands are disabled initially and opt-in still requires exact per-command approval',async()=>{
 const {root,executor:e}=setup();const operation=()=>({id:randomUUID(),tool:'recipient_command',args:{executable:process.execPath,args:['-e',"require('fs').writeFileSync('made.txt','yes')"],reason:'create fixture'}});
 expect((await e.run(operation())).success).toBe(false);e.setCommandsEnabled(true);const denied=operation(),p=e.run(denied);expect(existsSync(join(root,'made.txt'))).toBe(false);await e.approve(denied.id,false);expect((await p).success).toBe(false);expect(existsSync(join(root,'made.txt'))).toBe(false);
 const allowed=operation(),q=e.run(allowed);await e.approve(allowed.id,true);expect((await q).success).toBe(true);expect(readFileSync(join(root,'made.txt'),'utf8')).toBe('yes');
});
test('a manual save during backup is never overwritten by the agent replacement',()=>{
 const {root,executor:e}=setup(),path=join(root,'a.txt');writeFileSync(path,'original');const before=e.read('a.txt'),prepare=e.db.prepare.bind(e.db);let injected=false;
 e.db.prepare=(sql:string)=>{const statement=prepare(sql);if(sql.startsWith('INSERT INTO backups')){const run=statement.run.bind(statement);statement.run=(...args:any[])=>{const result=run(...args);if(!injected){injected=true;writeFileSync(path,'manual saved during backup');}return result;};}return statement;};
 expect(()=>e.write({path:'a.txt',text:'agent replacement',expectedHash:before.sha256})).toThrow(/改变|修改|冲突/);expect(readFileSync(path,'utf8')).toBe('manual saved during backup');expect(e.backups().map((b:any)=>e.backup(b.id).bytes.toString())).toContain('original');
});
test('a late write through an existing editor handle remains recoverable',()=>{
 const {root,executor:e}=setup(),path=join(root,'a.txt');writeFileSync(path,'original');const before=e.read('a.txt'),fd=openSync(path,'r+');try{e.write({path:'a.txt',text:'agent replacement',expectedHash:before.sha256});writeSync(fd,'late edit',0,'utf8');expect(readFileSync(path,'utf8')).toBe('agent replacement');expect(e.backup(e.backups()[0].id).bytes.toString()).toBe('late edit');}finally{closeSync(fd);}
});
test('permanently rejected tool replies are reported once instead of retried forever',async()=>{
 const express=(await import('express')).default,{dir,root}=setup(),id=randomUUID(),operation=call('read','a.txt');writeFileSync(join(root,'a.txt'),'read me');let deliveries=0;
 const state=()=>({id,title:'reject',epoch:'one',busy:true,events:[],nextAfter:0,tools:[operation]}),app=express();app.use(express.json());app.post('/agent-share/api/:id/pair',(_q,r)=>r.json(state()));app.get('/agent-share/api/:id/state',(_q,r)=>r.json(state()));app.post('/agent-share/api/:id/tools/:call',(_q,r)=>{deliveries++;r.status(400).json({error:'permanent rejection'});});app.post('/agent-share/api/:id/stop',(_q,r)=>r.json({stopped:true}));const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));cleanup.push(()=>new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());}));
 const connection=await startSponsoredConnector(`http://127.0.0.1:${(server.address() as any).port}/agent-share/?invite=${id}#key=${'a'.repeat(64)}`,{folder:root,dataDir:join(dir,'connection')});cleanup.push(()=>connection.close());await expect.poll(()=>deliveries).toBeGreaterThan(0);await new Promise(r=>setTimeout(r,2200));expect(deliveries).toBeLessThanOrEqual(2);expect(connection.snapshot().error).toContain('permanent rejection');
},10000);
test('cancelling pending confirmation prevents a later click from executing it',async()=>{
 const {root,executor:e}=setup(),edit=call('write','new.txt',{text:'x',expectedHash:null});const p=e.run(edit);await e.cancel();expect((await p).success).toBe(false);await expect(e.approve(edit.id,true)).rejects.toThrow();expect(existsSync(join(root,'new.txt'))).toBe(false);
});
test('a successful relay poll cancels a running command removed by the host',async()=>{
 const express=(await import('express')).default,{dir,root}=setup(),id=randomUUID(),operation={id:randomUUID(),tool:'recipient_command',args:{executable:process.execPath,args:['-e',"require('fs').writeFileSync('started','yes');setTimeout(()=>require('fs').writeFileSync('late','no'),4000)"],reason:'cancellation fixture'}};
 let active=true;const state=()=>({id,title:'cancel',epoch:'one',busy:active,events:[],nextAfter:0,tools:active?[operation]:[]});const app=express();app.use(express.json());app.post('/agent-share/api/:id/pair',(_q,r)=>r.json({...state(),tools:[]}));app.get('/agent-share/api/:id/state',(_q,r)=>r.json(state()));app.post('/agent-share/api/:id/tools/:call',(_q,r)=>r.json({accepted:true}));app.post('/agent-share/api/:id/stop',(_q,r)=>r.json({stopped:true}));const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));cleanup.push(()=>new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());}));
 const connection=await startSponsoredConnector(`http://127.0.0.1:${(server.address() as any).port}/agent-share/?invite=${id}#key=${'a'.repeat(64)}`,{folder:root,dataDir:join(dir,'connection')});cleanup.push(()=>connection.close());connection.executor.setCommandsEnabled(true);
 await expect.poll(()=>connection.executor.approvals().length).toBe(1);const approved=connection.executor.approve(operation.id,true);await expect.poll(()=>existsSync(join(root,'started'))).toBe(true);active=false;
 await expect.poll(()=>connection.snapshot().busy).toBe(false);await expect.poll(()=>connection.executor.pending.size,{timeout:1500}).toBe(0);expect((await approved).success).toBe(false);expect(existsSync(join(root,'late'))).toBe(false);
},10000);
test('a second local executor cannot open the same receipt store',()=>{
 const {root,dir}=setup();expect(()=>new LocalExecutor(root,join(dir,'private'))).toThrow(/运行|连接|锁/);
});
test('invitation URLs require HTTPS outside loopback and cannot select arbitrary routes',()=>{
 const base='https://example.com/computers/11111111-1111-4111-8111-111111111111/agent-share/?invite=22222222-2222-4222-8222-222222222222#key='+'a'.repeat(64);expect(parseSponsoredInvite(base).base).toContain('/agent-share/');
 for(const invalid of [base.replace('https:','http:'),base.replace('/agent-share/','/api/settings'),base.replace('example.com','user:pw@example.com')])expect(()=>parseSponsoredInvite(invalid)).toThrow();
});
test('loopback APIs require the per-launch token and same origin, and remote redirects are refused',async()=>{
 const express=(await import('express')).default;const {SponsoredAgents}=await import('../src/server/sponsored-agent.js');const {sponsoredAgentRoutes}=await import('../src/server/sponsored-agent-routes.js');
 const dir=mkdtempSync(join(tmpdir(),'recipient-http-')),folder=join(dir,'files');mkdirSync(folder);writeFileSync(join(folder,'a.txt'),'before');cleanup.push(async()=>rmSync(dir,{recursive:true,force:true}));
 const service=new SponsoredAgents({dataDir:join(dir,'host'),factory:async()=>({start:async()=>{},text:async()=>{},stop:async()=>{},close:async()=>{}})});cleanup.push(()=>service.close());const routers=sponsoredAgentRoutes({dataDir:join(dir,'host'),projectRoot:process.cwd(),service});const app=express();app.use('/agent-share',routers.guests);const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));cleanup.push(()=>new Promise<void>(r=>server.close(()=>r())));const base=`http://127.0.0.1:${(server.address() as any).port}`,invite=service.create({title:'test'}),url=base+'/agent-share/?invite='+invite.id+'#key='+invite.token;
 const connection=await startSponsoredConnector(url,{folder,dataDir:join(dir,'private')});cleanup.push(()=>connection.close());const local=new URL(connection.url),headers={Authorization:'Bearer '+new URLSearchParams(local.hash.slice(1)).get('key'),'Content-Type':'application/json'};
 expect((await fetch(local.origin+'/state')).status).toBe(403);expect((await fetch(local.origin+'/state',{headers})).status).toBe(200);expect((await fetch(local.origin+'/commands',{method:'POST',headers:{...headers,Origin:'https://foreign.example'},body:'{"enabled":true}'})).status).toBe(403);expect(connection.executor.commandsEnabled).toBe(false);
 expect((await fetch(local.origin+'/commands',{method:'POST',headers,body:'{"enabled":true}'})).status).toBe(403);
 expect((await fetch(local.origin+'/commands',{method:'POST',headers:{...headers,Origin:local.origin},body:'{"enabled":true}'})).status).toBe(200);
 const redirectApp=express();redirectApp.post('/agent-share/api/:id/pair',(_req,res)=>res.redirect(307,'https://example.com/steal'));const redirect=redirectApp.listen(0,'127.0.0.1');await new Promise<void>(r=>redirect.once('listening',r));cleanup.push(()=>new Promise<void>(r=>redirect.close(()=>r())));
 const redirected=`http://127.0.0.1:${(redirect.address() as any).port}/agent-share/?invite=${invite.id}#key=${invite.token}`;await expect(startSponsoredConnector(redirected,{folder,dataDir:join(dir,'redirect')})).rejects.toThrow();
});
