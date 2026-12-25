import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';

it('shares resource reads, stays quiet while subscribed, catches up on changes and falls back on disconnect',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();
  await page.route('**/fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Resource</title>'}));
  await page.goto(vite.resolvedUrls!.local[0]+'fixture');
  await page.clock.install();
  await page.evaluate(async()=>{
   const load=new Function('path','return import(path)');
   const {attachWorkspaceLive}=await load('/src/client/workspace-live-client.ts' );
   const {workspaceResource}=await load('/src/client/workspace-resource.ts' );
   const socket=Object.assign(new EventTarget(),{readyState:1});
   const send=(message:unknown)=>socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(message)}));
   const state={reads:0,seen:[] as number[],send,detach:attachWorkspaceLive(socket,()=>'local')};
   send({type:'workspace.live',version:1,channel:'state',resources:true});
   const reader=()=>workspaceResource('friends',async()=>++state.reads,3000);
   for(let i=0;i<2;i++)reader().subscribe((value:number)=>state.seen.push(value));
   Object.assign(window,{state});
  });
  const reads=()=>page.evaluate(()=>(window as any).state.seen);
  await page.clock.fastForward(15000);expect(await reads()).toEqual([1,1]);
  await page.evaluate(()=>{for(const resource of ['human','friends','friends'])(window as any).state.send({type:'workspace.resource',resource});});
  await page.clock.fastForward(200);expect(await reads()).toEqual([1,1,2,2]);
  await page.evaluate(()=>(window as any).state.detach());await page.clock.fastForward(3100);
  expect(await reads()).toEqual([1,1,2,2,3,3]);
 }finally{await browser.close();await vite.close();}
},30000);
