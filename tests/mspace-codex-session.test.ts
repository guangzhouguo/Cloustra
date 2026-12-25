import {it,expect,afterEach} from 'vitest';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
// @ts-ignore Portable connector source.
import {CodexSession} from '../public/mspace/agent.mjs';
const clean:Array<()=>Promise<void>>=[];afterEach(async()=>{for(const close of clean.splice(0))await close();});
it('keeps the conversation locally, streams replies, and waits for an explicit approval',async()=>{
 const root=mkdtempSync(join(tmpdir(),'mspace-codex-')),kernel=join(root,'codex-fixture');
 writeFileSync(kernel,`#!/usr/bin/env node
const rl=require('node:readline').createInterface({input:process.stdin});
const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');let turn;
rl.on('line',line=>{const m=JSON.parse(line);if(m.method==='initialize')send({id:m.id,result:{userAgent:'fixture'}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'local-thread-1'}}});
if(m.method==='thread/resume')send({id:m.id,result:{thread:{id:'local-thread-1'}}});
if(m.method==='turn/start'){turn=m;send({id:m.id,result:{turn:{id:'turn-1'}}});send({id:900,method:'item/commandExecution/requestApproval',params:{threadId:m.params.threadId,turnId:'turn-1',command:'create result.txt',reason:'fixture approval'}});}
if(m.id===900&&m.result){if(m.result.decision==='accept'){require('node:fs').writeFileSync(require('node:path').join(turn.params.cwd,'result.txt'),'done');send({method:'item/agentMessage/delta',params:{threadId:'local-thread-1',itemId:'answer',delta:'已处理'}});}send({method:'turn/completed',params:{threadId:'local-thread-1',turn:{id:'turn-1',status:'completed'}}});}});
process.on('SIGTERM',()=>setTimeout(()=>{require('node:fs').writeFileSync(require('node:path').join(process.cwd(),'exited.flag'),'yes');process.exit(0);},20));`,{mode:0o700});
 // A real child process is the upstream protocol fixture; local persistence and dispatch stay real.
 const mirror={filesDir:root,dataDir:join(root,'private'),manifest:{permission:'edit'},sync:async()=>({permission:'edit'})};
 const session=new CodexSession(mirror,{codex:kernel});clean.push(async()=>{await session.close();rmSync(root,{recursive:true,force:true});});
 await session.connect();await session.turn('请处理文件');
 await expect.poll(()=>session.snapshot().approvals.length).toBe(1);
 expect(session.snapshot().messages.some((m:any)=>m.role==='assistant')).toBe(false);
 await session.approve(900,'accept');
 await expect.poll(()=>session.snapshot().busy).toBe(false);
 expect(readFileSync(join(root,'result.txt'),'utf8')).toBe('done');
 expect(session.snapshot().messages.find((m:any)=>m.role==='assistant').text).toBe('已处理');
 expect(JSON.parse(readFileSync(join(root,'private','session.json'),'utf8')).threadId).toBe('local-thread-1');
 expect(readFileSync(join(root,'private','conversation.json'),'utf8')).toContain('请处理文件');
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});(mirror as any).pending=gate;
 let closed=false;const closing=session.close().then(()=>{closed=true;});
 try{await expect.poll(()=>existsSync(join(root,'exited.flag'))).toBe(true);expect(closed).toBe(false);}finally{release();await closing;}
});
it.each(['sync','start'])('honors Stop while the %s request is pending',async phase=>{
 const root=mkdtempSync(join(tmpdir(),'mspace-stop-')),kernel=join(root,'codex-fixture');
 writeFileSync(kernel,`#!/usr/bin/env node
const fs=require('node:fs'),p=require('node:path'),root=process.cwd();const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
require('node:readline').createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);if(m.method==='initialize')send({id:m.id,result:{}});if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'stop-thread'}}});if(m.method==='turn/start'){fs.writeFileSync(p.join(root,'started.flag'),'yes');const timer=setInterval(()=>{if(fs.existsSync(p.join(root,'release.flag'))){clearInterval(timer);send({id:m.id,result:{turn:{id:'slow-turn'}}});}},10);}if(m.method==='turn/interrupt'){send({id:m.id,result:{}});send({method:'turn/completed',params:{threadId:'stop-thread',turn:{id:'slow-turn',status:'interrupted'}}});}});`,{mode:0o700});
 let releaseSync!:()=>void;const gate=new Promise<void>(resolve=>{releaseSync=resolve;});
 const mirror={filesDir:root,dataDir:join(root,'private'),manifest:{permission:'edit'},sync:async()=>{if(phase==='sync')await gate;return {permission:'edit'};}};
 const session=new CodexSession(mirror,{codex:kernel});clean.push(async()=>{releaseSync();await session.close();rmSync(root,{recursive:true,force:true});});await session.connect();
 const turning=session.turn('test cancellation');
 if(phase==='start')await expect.poll(()=>existsSync(join(root,'started.flag'))).toBe(true);
 await session.stop();releaseSync();writeFileSync(join(root,'release.flag'),'yes');await turning;
 if(phase==='sync')expect(existsSync(join(root,'started.flag'))).toBe(false);
 await expect.poll(()=>session.snapshot().busy).toBe(false);
 expect(session.snapshot().status).toMatch(/取消|停止/);
});
