import {afterEach,expect,test} from 'vitest';import express from 'express';
import {mkdtemp,rm} from 'node:fs/promises';import{tmpdir}from'node:os';import{join}from'node:path';import{randomBytes,randomUUID}from'node:crypto';
import {SponsoredAgents} from '../src/server/sponsored-agent.js';import {sponsoredAgentRoutes} from '../src/server/sponsored-agent-routes.js';import type{RuntimeCallbacks,SponsoredRuntime}from'../src/server/sponsored-codex.js';
const closes:Array<()=>Promise<unknown>>=[];afterEach(async()=>{for(const close of closes.splice(0).reverse())await close();});
async function setup(){
 const dir=await mkdtemp(join(tmpdir(),'sponsored-agent-'));closes.push(()=>rm(dir,{recursive:true,force:true}));let now=Date.now();const models:Array<{callbacks:RuntimeCallbacks;messages:string[];stopped:boolean;release?:()=>void}>=[];let delayStart=false;
 const service=new SponsoredAgents({dataDir:dir,now:()=>now,factory:async callbacks=>{const record={callbacks,messages:[] as string[],stopped:false,release:undefined as undefined|(()=>void)};models.push(record);const runtime:SponsoredRuntime={start:async()=>{if(delayStart)await new Promise<void>(r=>record.release=r);},text:async t=>{record.messages.push(t);},stop:async()=>{record.stopped=true;},close:async()=>{record.stopped=true;}};return runtime;}});closes.push(()=>service.close());
 const router=sponsoredAgentRoutes({dataDir:dir,projectRoot:process.cwd(),service});const app=express();app.use('/agent-share',router.guests);const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));closes.push(()=>new Promise<void>(r=>server.close(()=>r())));const base=`http://127.0.0.1:${(server.address() as any).port}/agent-share/api/`;
 const create=(overrides={})=>service.create({title:'Guest',maxTurns:3,maxTokens:1000,...overrides});
 const request=async(id:string,path:string,body?:unknown,headers:Record<string,string>={})=>{const response=await fetch(base+id+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',Origin:new URL(base).origin,...headers},body:body===undefined?undefined:JSON.stringify(body)});return {status:response.status,body:await response.json()};};
 const pair=async(invite:ReturnType<typeof create>,executor=randomBytes(32).toString('hex'))=>{await request(invite.id,'/pair',{executor},{'X-Agent-Invite':invite.token});return executor;};
 return{dir,service,models,create,request,pair,advance:(ms:number)=>now+=ms,delay:()=>delayStart=true};
}
test('one invitation pairs idempotently to one executor and cannot authorize another invitation',async()=>{
 const f=await setup(),a=f.create(),b=f.create(),key=await f.pair(a);expect((await f.request(a.id,'/pair',{executor:key},{'X-Agent-Invite':a.token})).status).toBe(200);
 expect((await f.request(a.id,'/pair',{executor:'a'.repeat(64)},{'X-Agent-Invite':a.token})).status).toBe(409);expect((await f.request(b.id,'/state',undefined,{'X-Agent-Executor':key})).status).toBe(403);
 expect((await f.request(a.id,'/turn',{requestId:randomUUID(),text:'hello'},{'X-Agent-Executor':key,Origin:'https://attacker.example'})).status).toBe(403);expect(f.models).toHaveLength(0);
});
test('turn retries are idempotent, tool replies are scoped and cumulative usage is counted once',async()=>{
 const f=await setup(),a=f.create(),key=await f.pair(a),headers={'X-Agent-Executor':key},requestId=randomUUID();
 expect((await f.request(a.id,'/turn',{requestId,text:'Edit file'},headers)).status).toBe(202);await expect.poll(()=>f.models[0]?.messages.length).toBe(1);
 expect((await f.request(a.id,'/turn',{requestId,text:'Edit file'},headers)).status).toBe(202);expect((await f.request(a.id,'/turn',{requestId,text:'Another task'},headers)).status).toBe(409);
 const done=f.models[0].callbacks.execute('recipient_files',{operation:'read',path:'a.txt'});const state=await f.request(a.id,'/state',undefined,headers);expect(state.body.tools).toHaveLength(1);
 const id=state.body.tools[0].id;expect((await f.request(a.id,'/tools/'+randomUUID(),{success:true,contentItems:[{type:'inputText',text:'fake'}]},headers)).status).toBe(409);
 const reply={success:true,contentItems:[{type:'inputText',text:'actual'}]};expect((await f.request(a.id,'/tools/'+id,reply,headers)).status).toBe(200);expect(await done).toEqual(reply);expect((await f.request(a.id,'/tools/'+id,reply,headers)).status).toBe(200);
 for(let i=0;i<2;i++)f.models[0].callbacks.onEvent({type:'usage',input:100,cachedInput:25,output:7,total:107});f.models[0].callbacks.onEvent({type:'complete',status:'completed'});
 const result=await f.request(a.id,'/state',undefined,headers);expect(result.body.usage).toMatchObject({turns:1,input:100,cachedInput:25,output:7,total:107});expect(result.body.busy).toBe(false);
});
test('revocation cancels a pending operation and late results cannot restart it',async()=>{
 const f=await setup(),a=f.create(),key=await f.pair(a),h={'X-Agent-Executor':key};await f.request(a.id,'/turn',{requestId:randomUUID(),text:'write'},h);await expect.poll(()=>f.models.length).toBe(1);
 const pending=f.models[0].callbacks.execute('recipient_files',{operation:'write',path:'a',text:'b',expectedHash:null});const state=await f.request(a.id,'/state',undefined,h);await f.service.revoke(a.id);expect((await pending).success).toBe(false);expect(f.models[0].stopped).toBe(true);
 expect((await f.request(a.id,'/tools/'+state.body.tools[0].id,{success:true,contentItems:[]},h)).status).toBe(403);
});
test('a maximum-size UTF-8 file reply survives metadata and JSON escaping over HTTP',async()=>{
 const f=await setup(),a=f.create(),key=await f.pair(a),headers={'X-Agent-Executor':key};await f.request(a.id,'/turn',{requestId:randomUUID(),text:'read'},headers);await expect.poll(()=>f.models.length).toBe(1);
 for(const text of ['x'.repeat(128*1024),'\u0001'.repeat(128*1024)]){const done=f.models[0].callbacks.execute('recipient_files',{operation:'read',path:'a.txt'}),state=await f.request(a.id,'/state',undefined,headers),result={success:true,contentItems:[{type:'inputText',text:JSON.stringify({path:'a.txt',text,sha256:'a'.repeat(64)})}]};expect((await f.request(a.id,'/tools/'+state.body.tools[0].id,result,headers)).status).toBe(200);expect(await done).toEqual(result);}
});
test('expiry, turn limits and cumulative token limits stop new inference',async()=>{
 const f=await setup(),a=f.create({maxTurns:1}),key=await f.pair(a),h={'X-Agent-Executor':key};await f.request(a.id,'/turn',{requestId:randomUUID(),text:'first'},h);await expect.poll(()=>f.models.length).toBe(1);f.models[0].callbacks.onEvent({type:'complete',status:'completed'});
 expect((await f.request(a.id,'/turn',{requestId:randomUUID(),text:'second'},h)).status).toBe(429);
 const b=f.create({maxTokens:100}),kb=await f.pair(b),hb={'X-Agent-Executor':kb};await f.request(b.id,'/turn',{requestId:randomUUID(),text:'task'},hb);await expect.poll(()=>f.models.length).toBe(2);f.models[1].callbacks.onEvent({type:'usage',input:99,cachedInput:0,output:10,total:109});await expect.poll(()=>f.models[1].stopped).toBe(true);
 f.advance(8*86400_000);expect((await f.request(a.id,'/state',undefined,h)).status).toBe(403);
});
test('stop during runtime startup prevents submitting the delayed task',async()=>{
 const f=await setup();f.delay();const a=f.create(),key=await f.pair(a),h={'X-Agent-Executor':key};await f.request(a.id,'/turn',{requestId:randomUUID(),text:'delayed'},h);await expect.poll(()=>!!f.models[0]?.release).toBe(true);await f.request(a.id,'/stop',{},h);f.models[0].release!();await new Promise(r=>setTimeout(r,20));expect(f.models[0].messages).toEqual([]);
});
test('unknown tools and disconnected executors fail closed; a third active guest cannot start',async()=>{
 const f=await setup();const all=[];for(let i=0;i<3;i++){const a=f.create(),key=await f.pair(a);all.push({a,h:{'X-Agent-Executor':key}});}
 for(const item of all.slice(0,2))expect((await f.request(item.a.id,'/turn',{requestId:randomUUID(),text:'work'},item.h)).status).toBe(202);
 expect((await f.request(all[2].a.id,'/turn',{requestId:randomUUID(),text:'work'},all[2].h)).status).toBe(429);
 await expect.poll(()=>f.models.length).toBe(2);expect((await f.models[0].callbacks.execute('exec_command',{cmd:'bad'})).success).toBe(false);
 f.advance(61_000);await f.service.sweep();expect(f.models.every(m=>m.stopped)).toBe(true);
});
test('a cancelled delayed startup cannot close the replacement session',async()=>{
 const f=await setup();f.delay();const a=f.create(),key=await f.pair(a),h={'X-Agent-Executor':key};await f.request(a.id,'/turn',{requestId:randomUUID(),text:'old'},h);await expect.poll(()=>!!f.models[0]?.release).toBe(true);await f.request(a.id,'/stop',{},h);
 await f.request(a.id,'/turn',{requestId:randomUUID(),text:'new'},h);await expect.poll(()=>!!f.models[1]?.release).toBe(true);f.models[0].release!();await new Promise(r=>setTimeout(r,10));f.models[1].release!();await expect.poll(()=>f.models[1].messages).toEqual(['new']);expect(f.models[1].stopped).toBe(false);
});
