import {it,expect,afterEach} from 'vitest';
import express from 'express';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MspaceShares} from '../src/server/mspace-shares';
import {mspaceShareRoutes} from '../src/server/mspace-share-routes';
// @ts-ignore Standalone download source.
import {startConnector} from '../public/mspace/agent.mjs';
const clean:Array<()=>Promise<void>>=[];afterEach(async()=>{for(const close of clean.splice(0))await close();});
it('serves a local session without disclosing the host invitation and rejects other origins and unauthenticated local calls',async()=>{
 const root=mkdtempSync(join(tmpdir(),'mspace-local-http-')),host=new MspaceShares(join(root,'mspace-shares.sqlite'));
 const invitation=host.create({title:'本地会话',permission:'edit',files:[{name:'main.c',bytes:Buffer.from('int x=1;')}]});
 const routers=mspaceShareRoutes({dataDir:root,projectRoot:process.cwd()}),app=express();app.use('/mspace',routers.guests);
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const invite=`http://127.0.0.1:${(server.address() as {port:number}).port}/mspace/?space=${invitation.id}#key=${invitation.token}`;
 const kernel=join(root,'codex-fixture');writeFileSync(kernel,`#!/usr/bin/env node
const r=require('node:readline').createInterface({input:process.stdin});r.on('line',l=>{const m=JSON.parse(l);if(m.id)process.stdout.write(JSON.stringify({id:m.id,result:m.method==='initialize'?{}:{thread:{id:'local-thread'}}})+'\\n');});`,{mode:0o700});
 const connector=await startConnector(invite,{dataDir:join(root,'recipient'),codex:kernel});
 clean.push(async()=>{await connector.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));routers.close();host.close();rmSync(root,{recursive:true,force:true});});
 const url=new URL(connector.url),key=new URLSearchParams(url.hash.slice(1)).get('key'),headers={Authorization:'Bearer '+key};
 const duplicate=await startConnector(invite,{dataDir:join(root,'recipient'),codex:kernel}).catch((error:Error)=>error);
 if(duplicate.close)await duplicate.close();expect(duplicate).toBeInstanceOf(Error);expect(duplicate.message).toContain('已经运行');
 expect(key).not.toBe(invitation.token);
 expect((await fetch(url.origin+'/local/state')).status).toBe(403);
 expect((await fetch(url.origin+'/local/state',{headers:{...headers,Origin:'https://evil.example'}})).status).toBe(403);
 const state=await(await fetch(url.origin+'/local/state',{headers})).json();expect(state.status).toBe('已连接我的 Codex');expect(JSON.stringify(state)).not.toContain(invitation.token);
 const files=await(await fetch(url.origin+'/remote',{headers})).json();expect(files.title).toBe('本地会话');
 expect((await fetch(url.origin+'/remote/../../api/settings',{headers})).status).not.toBe(200);
 expect((await fetch(url.origin+'/space.js')).status).toBe(200);
});
