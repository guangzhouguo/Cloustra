import {it,expect} from 'vitest';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {authorizeWebsiteDevice,openWebsitePasswords,type PasswordTransport} from '../src/shared/web-password-crypto';
import type {WebPasswordStatus} from '../src/shared/web-passwords';
// @ts-ignore Plain native ES module.
import {createWebsitePasswords} from '../native/desktop/web-passwords.mjs';
// @ts-ignore Plain native ES module.
import {websiteDevice} from '../native/desktop/website-device.mjs';
// @ts-ignore Plain native ES module.
import {createTaskTabAdapter} from '../native/desktop/task-tab-adapter.mjs';

it('fills only the pinned HTTPS task form through a one-time encrypted channel and never resumes agent control',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'task-website-')),binding={accountId:randomUUID(),brainId:randomUUID()};
 const db=new BrainWebPasswords(profile,binding.accountId,binding.brainId);
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 const ipc=Object.assign(new EventEmitter(),{handle(){},removeHandler(){}});
 const origin='https://login.example.test:8443',url=origin+'/login',phrase='fixture website phrase';
 const login={username:'fixture-owner',password:'synthetic web password'},sessionId=randomUUID(),taskId=randomUUID(),jobId=randomUUID();
 const body='<form method="post" action="/session"><input autocomplete="username"><input type="password" autocomplete="current-password"><button>Login</button></form>';
 const wire:string[]=[],actions:string[]=[];
 let cleanup=()=>{};
 try{
  const send:PasswordTransport=async op=>db.dispatch(op);
  const status=()=>db.dispatch({action:'status'}) as WebPasswordStatus;
  const vault=await openWebsitePasswords(binding,origin,status(),phrase,send);
  await vault.save(login,[]);await vault.save({username:'other-fixture',password:'another fixture'},[]);
  const selected=(await vault.list()).find(row=>row.username===login.username)!;
  const trusted=await authorizeWebsiteDevice(binding,status(),phrase,send);
  const safeStorage={isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'gnome_libsecret',
   encryptString:(s:string)=>Buffer.from(s),decryptString:(b:Buffer)=>b.toString()};
  const page=await browser.newPage();
  const bundle=await build({entryPoints:['native/desktop/task-website-form.ts'],bundle:true,write:false,format:'iife',globalName:'fixture'});
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body}));
  await page.goto(url);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate("window.events=[];window.receive=fixture.taskWebsiteForm();for(const key of ['input','change','click','submit'])document.addEventListener(key,e=>{events.push(key);e.preventDefault()},true)");
  const deliver=(request:unknown)=>page.evaluate((value:unknown)=>(window as any).receive(value),request);
  let last:unknown,grants='one',beforeFinal=async()=>{},checks=0;
  const frame={url,send(channel:string,id:string,request:unknown){
   expect(channel).toBe('website-password:task');last=request;wire.push(JSON.stringify(request));
   ipc.emit('website-password:task-result',{sender:wc,senderFrame:{}},id,false);
   void deliver(request).then(value=>{
    wire.push(JSON.stringify(value));ipc.emit('website-password:task-result',{sender:wc,senderFrame:frame},id,value);
   });
  }};
  const wc=Object.assign(new EventEmitter(),{isDestroyed:()=>false,isLoadingMainFrame:()=>false,getURL:()=>url,mainFrame:frame});
  const context={mode:'local'},tab={id:randomUUID(),context,view:{webContents:wc},loginPending:false,taskLogin:false,sensitive:false};
  const tabs={items:[tab],current:()=>undefined,add:()=>{queueMicrotask(()=>wc.emit('dom-ready'));return tab;},onChange(){}};
  const accounts={origin:'https://hub.example.test',status:'online',generation:1,safeStorage,
   data:{account:{id:binding.accountId,brainId:binding.brainId},session:{id:sessionId,expiresAt:Date.now()+60000},hosts:[{id:binding.brainId}]},
   request:async(_:string,{body}:any)=>{wire.push(JSON.stringify(body));return {value:await send(body.operation)};},
   credential:()=>({token:'fixture'}),fetch:async(url:string,init:RequestInit)=>{
    expect(url).toBe(accounts.origin+'/computers/'+binding.brainId+'/api/credentials/website-passwords');
    if(!init.method)return Response.json({...binding,sessionId,csrfToken:'fixture'});
    wire.push(String(init.body));
    const {operation:{input}}=JSON.parse(String(init.body));actions.push(input.action);
    expect(input.origin).toBe(origin);
    if(input.action==='websites')return Response.json({allowed:input.references.map(({id}:any)=>grants==='both'||id===selected.id)});
    expect(input.reference).toEqual({id:selected.id,revision:selected.revision});
    await beforeFinal();
    return Response.json({allowed:grants!=='revoked'});
   }};
  const manager=createWebsitePasswords({profile,root:profile,accounts,tabs,ipc,window:new EventEmitter(),blocked:()=>false,notify(){}});
  cleanup=()=>manager.close();
  const device=websiteDevice(profile,safeStorage,accounts.origin,binding);
  const adapter=createTaskTabAdapter({tabs,getContext:()=>context,bindLogin:()=>manager.bindTaskLogin(binding.brainId),
   verifyLogin:async(input:unknown,check:()=>void)=>{check();checks++;expect(input).toEqual({taskId,jobId,pageId:tab.id,origin,sessionId});}});
  const run=async(target=origin)=>{
   Object.assign(tab,{loginPending:false,taskLogin:false,sensitive:false});
   await adapter.open(taskId,url);
   await adapter.execute(taskId,{kind:'websiteLogin',origin:target,sessionId},{jobId,admit(){}});
  };
  const empty=async()=>expect(await page.locator('input[type=password]').first().inputValue()).toBe('');
  await expect(run()).rejects.toThrow(); // No trusted device.
  device.save(trusted.status,trusted.token);
  await expect(run('https://login.example.test')).rejects.toThrow();
  for(const extra of ['<iframe></iframe>','<input autocomplete="one-time-code">','<span>验证码</span>',body,
   '<base target="_blank">','<input type="password" form="login">',
   '<input type="submit" form="login" formaction="https://other.example.test">']){
   await page.evaluate(html=>{document.body.innerHTML=html;document.forms[0].id='login';},body+extra);
   await expect(run()).rejects.toThrow();await empty();
  }
  expect(actions).toEqual([]);
  await page.evaluate(html=>{document.body.innerHTML=html;},body);
  grants='both';await expect(run()).rejects.toThrow();await empty();
  grants='revoked';await expect(run()).rejects.toThrow();await empty();
  grants='one';beforeFinal=async()=>{accounts.generation++;};
  await expect(run()).rejects.toThrow();await empty();
  beforeFinal=async()=>page.evaluate(()=>{document.forms[0].replaceWith(document.forms[0].cloneNode(true));});
  await expect(run()).rejects.toThrow();await empty();
  beforeFinal=async()=>{};actions.length=0;checks=0;
  await run();
  expect(actions).toEqual(['websites','website']);expect(checks).toBe(2);
  expect(tab).toMatchObject({loginPending:true,taskLogin:true,sensitive:true});
  expect(await page.locator('input[autocomplete=username]').inputValue()).toBe(login.username);
  expect(await page.locator('input[type=password]').inputValue()).toBe(login.password);
  expect(await page.evaluate('events')).toEqual([]);
  expect(await deliver(last)).toBe(false);
  expect(ipc.listenerCount('website-password:task-result')).toBe(0);
  for(const command of [{kind:'read'},{kind:'click',selector:'button'},{kind:'key',key:'Enter'},{kind:'navigate',url}]){
   await expect(adapter.execute(taskId,command)).rejects.toThrow(/本人/);
  }
  for(const term of [login.username,login.password,phrase,trusted.token,'other-fixture'])expect(wire.join('')).not.toContain(term);
 }finally{cleanup();await browser.close();db.close();await rm(profile,{recursive:true,force:true});}
},30000);
