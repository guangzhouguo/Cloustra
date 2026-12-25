import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {it,expect} from 'vitest';
import {BrowserEngine} from '../src/server/browser/engine';import {BrowserStore} from '../src/server/browser/store';import {BrowserService} from '../src/server/browser/service';
import {validateBrowserJob} from '../src/client/BrowserWorkspace';import type {BrowserSnapshot,BrowserDecisionInput} from '../src/shared/browser';

it('integrates a human fixture click, real Chrome, persisted task resume and client payload validation without model screenshots',async()=>{
 const server=createServer((req,res)=>{
  if(req.url?.startsWith('/sorry')){res.setHeader('Content-Type','text/html');res.end('<style>body{margin:0}a{display:block;width:180px;height:70px}</style><a href="/search?q=fixture">Finish local test interaction</a>');return;}
  if(req.url?.startsWith('/search')){res.setHeader('Content-Type','text/html');res.end('<h1>Fixture results</h1><a href="https://example.com/reference">Original reference</a>');return;}
  res.setHeader('Content-Type','text/plain');res.end('<rss><item><title>Reference</title><link>https://example.com/reference</link></item></rss>');
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 const dir=await mkdtemp(join(tmpdir(),'butler-verify-flow-'));const engine=new BrowserEngine({dataDir:dir,allowTestOrigins:[origin]});const store=new BrowserStore(join(dir,'state.sqlite'));const inputs:BrowserDecisionInput[]=[];
 const canonical=(snapshot:BrowserSnapshot):BrowserSnapshot=>({...snapshot,url:snapshot.url.includes('/bing')?'https://www.bing.com/search?q=fixture&format=rss':snapshot.url.replace(origin,'https://www.google.com')});
 const service=new BrowserService({store,projectRoot:dir,dataDir:dir,isConfigured:()=>true,
  engine:{navigate:async(id,url)=>canonical(await engine.navigate(id,origin+(url.includes('bing.com')?'/bing':'/sorry/fixture'))),read:async id=>canonical(await engine.read(id)),act:(...args)=>engine.act(...args),download:(...args)=>engine.download(...args),verificationFrame:id=>engine.verificationFrame(id),verificationInput:(...args)=>engine.verificationInput(...args),closePage:id=>engine.closePage(id),close:()=>engine.close()},
  driverFactory:async()=>({close:async()=>{},decide:async input=>{inputs.push(input);return input.observations.length?{kind:'present',title:'Fixture complete',summary:'Observed both providers',cards:[]}:{kind:'search',query:'fixture'};}}),
 });
 try {
  const start=service.start({requestId:randomUUID(),text:'Find fixture',model:'deepseek-v4-flash'});await service.idle();
  const paused=validateBrowserJob(start.id,service.get(start.id));expect(paused.status).toBe('waiting');expect(paused.verification).toBeTruthy();
  const verificationId=paused.verification!.id;const frame=await service.verificationFrame(start.id,verificationId);
  const next=await service.verificationInput(start.id,{requestId:randomUUID(),verificationId,frameId:frame.id,action:{kind:'click',x:50,y:30}});expect(next.id).not.toBe(frame.id);
  const queued=service.continueVerification(start.id,{requestId:randomUUID(),verificationId,action:'continue'});expect(validateBrowserJob(start.id,queued).status).toBe('queued');
  await service.idle();const done=validateBrowserJob(start.id,service.get(start.id));expect(done.status).toBe('completed');expect(done.verification).toBeUndefined();
  expect(done.searches?.[0].results[0].providers).toEqual(['google','bing']);expect(done.sources).toHaveLength(2);expect(inputs).toHaveLength(2);
  expect(JSON.stringify(inputs)).not.toContain('data:image');expect(JSON.stringify(store.record(start.id))).not.toContain('data:image');expect(JSON.stringify(inputs)).not.toContain('Finish local test interaction');
 }finally{await service.close();store.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(dir,{recursive:true,force:true});}
},20000);
