import {test,expect} from 'vitest';
import {chromium} from 'playwright-core';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {OwnedBrowserSource} from '../src/server/browser/standalone/source-core';
import {DAILY_CHROME_LIMITS} from '../src/shared/daily-chrome';

test('owned capture reuses the supplied runtime, retains existing pages and scopes new pages to their owner',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'owned-browser-source-')),context=await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true});
 const server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<title>Owned fixture</title><p>Ordinary document</p>');});server.listen(0,'127.0.0.1');await once(server,'listening');
 const existing=await context.newPage();await existing.setContent('<p>Existing page</p>');let starts=0;const pages=new Map();const source=new OwnedBrowserSource({openContext:async()=>{starts++;return context;},clearStartupPages:false,onPage:(id,page)=>pages.set(id,page)});
 try{
  await Promise.all([source.start(),source.start()]);expect(starts).toBe(1);expect(existing.isClosed()).toBe(false);
  const events:Array<{id:string;kind:string}>=[];source.onEvent((id,event)=>events.push({id,kind:event.kind}));
  const created=await source.create('owner-a');expect(pages.has(created.sourceId)).toBe(true);expect(pages.get(created.sourceId)).not.toBe(existing);
  await source.call('owner-a',created.sourceId,{kind:'navigate',url:'http://127.0.0.1:'+(server.address()as{port:number}).port+'/'});
  await expect.poll(()=>events.some(event=>event.id===created.sourceId&&event.kind==='source.initial')).toBe(true);
  await expect(source.call('owner-b',created.sourceId,{kind:'reload'})).rejects.toMatchObject({status:403});expect(existing.isClosed()).toBe(false);
  const assigned='3ae5f8c1-06ca-45de-9c4d-91069f6d68cf',native=await source.create('owner-a',undefined,assigned);expect(native.sourceId).toBe(assigned);await expect(source.create('owner-a',undefined,assigned)).rejects.toMatchObject({status:409});
 }finally{await source.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(profile,{recursive:true,force:true});}
},20000);

test('concurrent owned page creation stays within the source protocol capacity',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'owned-browser-capacity-')),context=await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true});
 const source=new OwnedBrowserSource({openContext:async()=>context});
 try{
  await source.start();
  const limit=DAILY_CHROME_LIMITS.sources;
  const results=await Promise.allSettled(Array.from({length:limit+1},()=>source.create('owner-a')));
  expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(limit);
  expect(results.filter(result=>result.status==='rejected')).toEqual([expect.objectContaining({reason:expect.objectContaining({status:429})})]);
  expect(source.status().tabs).toBe(limit);
  expect(context.pages()).toHaveLength(limit);
  const first=results.find(result=>result.status==='fulfilled');
  if(first?.status!=='fulfilled')throw Error('No owned page created');
  await source.call('owner-a',first.value.sourceId,{kind:'close'});
  await expect(source.create('owner-a')).resolves.toHaveProperty('sourceId');
  expect(source.status().tabs).toBe(limit);
 }finally{await source.close();await rm(profile,{recursive:true,force:true});}
},60000);
