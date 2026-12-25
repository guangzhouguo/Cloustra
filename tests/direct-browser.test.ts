import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {randomUUID} from 'node:crypto';
import {DirectWorkerPort} from '../src/server/direct-worker-port';
import {DirectManager} from '../src/server/direct-manager';
it('ordinary Chrome and the real native host prove readiness, read UTF8, send once and tear down',async()=>{
 const principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.invalid',preview:false};let sends=0;
 const thread=randomUUID(),requestId=randomUUID();let releaseReady:(()=>void)|undefined;
 const manager=new DirectManager({config:{enabled:true,stunServers:[]},workerFactory:callbacks=>{const port=new DirectWorkerPort(callbacks),send=port.send.bind(port);port.send=async(id,channel,frame)=>{if(channel==='control'&&JSON.parse(frame).type==='ready')await new Promise<void>(resolve=>releaseReady=resolve);await send(id,channel,frame);};return port;},authorize:()=>({csrfToken:'synthetic'}),execute:async op=>{if(op.type==='send'){sends++;return {status:202,body:{requestId:op.request.requestId,text:op.request.text}};}return {status:200,body:{text:'合成🙂'.repeat(10000)}};}});
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/direct.html`);
  await page.exposeFunction('signalFixture',async(path:string,init:{method?:string;body?:any})=>{
   if(path.endsWith('/capabilities'))return manager.capabilities();
   if(path==='/api/direct/peers')return manager.create(principal,init.body.offer);
   const id=path.split('/')[4];if(path.endsWith('/signal'))return manager.signal(principal,id,init.body);
   if(path.endsWith('/renew'))return manager.renew(principal,id);
   manager.remove(principal,id);return undefined;
  });
  const completion=page.evaluate(async({thread,requestId})=>{
   const {NativeDirectPeer}=await (new Function('return import("/src/client/direct-peer.ts")'))();let failure='';
   const peer=new NativeDirectPeer({signal:(path:string,method:string,body:unknown)=>(window as any).signalFixture(path,{method,body}),onFailure:(e:Error)=>failure=e.message,onEvent:()=>{}});
   try{(window as any).fixtureReady=false;await peer.start();(window as any).fixtureReady=true;const read=await peer.request({type:'history',sessionId:thread,query:{}});const sent=await peer.request({type:'send',sessionId:thread,request:{requestId,text:'synthetic fixture only'}});return {length:(read.body as any).text.length,sent:sent.body,failure,stats:peer.stats};}finally{peer.close();}
  },{thread,requestId});
  void completion.catch(()=>{});await expect.poll(()=>!!releaseReady,{timeout:8000}).toBe(true);
  expect(await page.evaluate(()=>(window as any).fixtureReady)).toBe(false);releaseReady!();const result=await completion;
  expect(result.length).toBe(40000);expect(result.sent).toMatchObject({requestId,text:'synthetic fixture only'});expect(result.failure).toBe('');expect(sends).toBe(1);expect(errors).toEqual([]);expect(result.stats.localCandidateType).not.toBe('relay');expect(result.stats.remoteCandidateType).not.toBe('relay');
 }finally{await browser.close();await vite.close();await manager.close();}
},25000);
it('manual UI uses v2 global state, settings and files while business HTTP and cloud inbox are blocked',async()=>{
 const {createHash}=await import('node:crypto');const principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.invalid',preview:false};
 const thread=randomUUID(),requestId=randomUUID(),fileId=randomUUID(),bytes=Buffer.from('synthetic direct file'),hash=createHash('sha256').update(bytes).digest('hex');
 const {bindVerificationSession}=await import('../src/server/browser/verification-session');const sharp=(await import('sharp')).default;const jpeg=await sharp({create:{width:480,height:800,channels:3,background:'#d0e0f0'}}).jpeg().toBuffer();const jobId=randomUUID(),verificationId=randomUUID();let inputs=0;
 const verification={get:()=>({status:'waiting',verification:{id:verificationId}}),openVerificationStream:async(_id:string,_verification:string,publish:any)=>{publish({id:randomUUID(),verificationId,width:480,height:800,image:'data:image/jpeg;base64,'+jpeg.toString('base64')});return {input:async()=>{inputs++;},refresh:async()=>{},close:async()=>{}};}};
 let writes=0,reads=0,httpBusiness=0,blocked=false,currentPeer='',snapshotReleases=0;const bootstrap={csrfToken:'synthetic-csrf',messages:[] as {id:string}[],tasks:[] as {id:string}[]};
 const manager=new DirectManager({config:{enabled:true,stunServers:[]},authorize:()=>({csrfToken:'synthetic-csrf'}),execute:async()=>({status:200,body:{}}),business:{
  verification:(wire,authorized)=>bindVerificationSession(wire,verification as any,authorized),
  execute:async call=>{if(call.operation==='core.bootstrap'){reads++;return {kind:'json',status:200,body:bootstrap};}if(call.operation==='codex.send'){writes++;return {kind:'json',status:202,body:{requestId:call.body&&typeof call.body==='object'&&'requestId'in call.body?call.body.requestId:undefined}};}if(call.operation==='core.settings')return {kind:'json',status:200,body:{ok:true}};return {kind:'json',status:200,body:{fixture:'direct'}};},
  transfers:{createUpload:async()=>{throw Error('unused');},writeChunk:async()=>{throw Error('unused');},status:async()=>{throw Error('unused');},completeUpload:async()=>{throw Error('unused');},prune:async()=>{},openDownload:async()=>({id:fileId,name:'synthetic.pdf',mime:'application/pdf',size:bytes.length,version:hash,sha256:hash,blockBytes:65536}),readDownload:async()=>({index:0,offset:0,bytes,sha256:hash}),release:async()=>{snapshotReleases++;}},
 }});
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}}),errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.routeWebSocket('**/events',socket=>socket.close());
  await page.route('**/api/**',async route=>{const request=route.request(),path=new URL(request.url()).pathname,method=request.method(),body=request.postData()?request.postDataJSON():undefined;const json=(value:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
   if(path==='/api/direct/capabilities')return json(manager.capabilities());
   if(path==='/api/direct/peers'){const peer=await manager.create(principal,body.offer,{version:body.version,maxFrameBytes:body.maxFrameBytes});currentPeer=peer.peerId;return json(peer,201);}
   const id=path.split('/')[4];if(path.endsWith('/signal'))return json(await manager.signal(principal,id,body));if(path.startsWith('/api/direct/peers/')&&method==='DELETE'){manager.remove(principal,id);return route.fulfill({status:204});}
   if(blocked){httpBusiness++;return route.abort();}
   if(path==='/api/mobile/access')return json({mode:'public',paired:true,enabled:true,cloudInbox:true});if(path==='/api/cloud/state')return json({macOnline:false,canExecute:false,csrfToken:'cloud-fixture',threads:[],messages:[]});if(path==='/api/bootstrap')return json(bootstrap);return json({fixture:'http'});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/direct-ui.html`);
  await page.getByRole('button',{name:'直连（实验）',exact:true}).click();await expect.poll(()=>page.locator('#direct-state').textContent(),{timeout:8000}).toBe('ready');blocked=true;
  const result=await page.evaluate(async({thread,requestId})=>{const f=(window as any).directFixture;return [await f.apiGet(`/api/apps/codex/sessions/${thread}/history`),await f.apiPost(`/api/apps/codex/sessions/${thread}/messages`,{requestId,text:'synthetic only'}),await(await f.apiFile(`/api/uw/codex/sessions/${thread}/documents/${requestId}/download?revision=1`)).text(),await f.apiPost('/api/settings',{model:'deepseek-v4-pro'}),await f.apiGet('/api/mobile/access')];},{thread,requestId});
  expect(result).toMatchObject([{fixture:'direct'},{requestId},'synthetic direct file',{ok:true},{paired:true}]);expect(writes).toBe(1);expect(snapshotReleases).toBe(1);
  await page.evaluate(async({jobId,verificationId})=>{const {createLiveVerificationSession}=await(new Function('return import("/src/client/browser-verification-live.ts")'))();const session=createLiveVerificationSession(jobId,verificationId);(window as any).verificationFixture=session;await session.refresh();},{jobId,verificationId});
  await expect.poll(()=>page.evaluate(()=>(window as any).verificationFixture.getSnapshot().frame?.id)).toBeTruthy();
  expect(await page.evaluate(async()=>{const session=(window as any).verificationFixture,frame=session.getSnapshot().frame;const image=new Image();image.src=frame.image;await image.decode();session.presented(frame.id);await session.input({kind:'click',x:10,y:20},frame.id);session.close();return [image.naturalWidth,image.naturalHeight];})).toEqual([480,800]);expect(inputs).toBe(1);
  const before=reads;bootstrap.tasks=[{id:'synthetic-task'}];manager.broadcast({type:'state.changed'});await expect.poll(()=>page.locator('#service-data').textContent()).toContain('synthetic-task');expect(reads).toBeGreaterThan(before);
  await page.waitForTimeout(5500);expect(httpBusiness).toBe(0);expect(await page.locator('#direct-state').textContent()).toBe('ready');expect(await page.getByRole('textbox',{name:'Synthetic draft'}).inputValue()).toBe('保留草稿');
  const lostPeer=currentPeer;await page.evaluate(()=>{const controller=(window as any).directFixture.getDirectController();(window as any).recoveryStates=[];controller.subscribe(()=>(window as any).recoveryStates.push(controller.snapshot.state));});
  manager.remove(principal,lostPeer);await expect.poll(()=>page.evaluate(()=>(window as any).recoveryStates.includes('reconnecting')),{timeout:8000}).toBe(true);await expect.poll(()=>page.locator('#direct-state').textContent(),{timeout:8000}).toBe('ready');expect(currentPeer).not.toBe(lostPeer);expect(writes).toBe(1);expect(snapshotReleases).toBe(1);expect(httpBusiness).toBe(0);
  blocked=false;await page.getByRole('button',{name:'云端',exact:true}).click();expect(await page.evaluate(thread=>(window as any).directFixture.apiGet(`/api/apps/codex/sessions/${thread}/history`),thread)).toEqual({fixture:'http'});expect(errors).toEqual([]);
 }finally{await browser.close();await vite.close();await manager.close();}
},25000);
it('two ordinary Chrome tabs transact same-scope durable admissions and preserve both owners across reload',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const context=await browser.newContext(),a=await context.newPage(),b=await context.newPage(),url=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/direct.html`;
  await Promise.all([a.goto(url),b.goto(url)]);
  const thread=randomUUID(),first=randomUUID(),second=randomUUID(),duplicate=randomUUID();
  const load=async(page:typeof a)=>page.evaluate(async()=>{const module=await(new Function('return import("/src/client/message-route.ts")'))();(window as any).routing=module.getMessageRoutes();await(window as any).routing.refresh();});
  await Promise.all([load(a),load(b)]);
  const ca=a.evaluate(({thread,first})=>(window as any).routing.claim(thread,first,'cloud'),{thread,first}),cb=b.evaluate(({thread,second})=>(window as any).routing.claim(thread,second,'host'),{thread,second});
  expect(await Promise.all([ca,cb])).toEqual([true,true]);
  for(let i=0;i<20;i++){
    const candidate=i===0?duplicate:randomUUID();const duplicateResults=await Promise.all([a.evaluate(({thread,duplicate})=>(window as any).routing.claim(thread,duplicate,'cloud'),{thread,duplicate:candidate}),b.evaluate(({thread,duplicate})=>(window as any).routing.claim(thread,duplicate,'host'),{thread,duplicate:candidate})]);expect(duplicateResults.sort()).toEqual([false,true]);
  }
  await b.reload();await load(b);const owners=await b.evaluate(({thread,first,second,duplicate})=>[first,second,duplicate].map(id=>(window as any).routing.owner(thread,id)),{thread,first,second,duplicate});expect(owners.slice(0,2)).toEqual(['cloud','host']);expect(['cloud','host']).toContain(owners[2]);
 }finally{await browser.close();await vite.close();}
},12000);
it.each(['bootstrap','history'] as const)('surfaces the bounded multibyte size diagnostic during native %s without retry or fallback',async operation=>{
 const principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.invalid',preview:false};let oversized=0;const paths:string[]=[];
 const manager=new DirectManager({config:{enabled:true,stunServers:[]},authorize:()=>({csrfToken:'synthetic'}),execute:async op=>{if(op.type===operation){oversized++;return {status:200,body:{text:'中'.repeat(3*1024*1024)}};}return {status:200,body:{ok:true}};}});
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/direct.html`);
  await page.exposeFunction('sizeSignal',async(path:string,method:string,body:any)=>{paths.push(path);if(path.endsWith('/capabilities'))return manager.capabilities();if(path==='/api/direct/peers')return manager.create(principal,body.offer);const id=path.split('/')[4];if(path.endsWith('/signal'))return manager.signal(principal,id,body);if(path.endsWith('/renew'))return manager.renew(principal,id);manager.remove(principal,id);});
  const proof=await page.evaluate(async operation=>{const {NativeDirectPeer}=await(new Function('return import("/src/client/direct-peer.ts")'))();let failure='';const peer=new NativeDirectPeer({signal:(path:string,method:string,body:unknown)=>(window as any).sizeSignal(path,method,body),onFailure:(error:Error)=>failure=error.message,onEvent:()=>{}});let result:any,error='';try{await peer.start();if(operation==='history')result=await peer.request({type:'history',sessionId:crypto.randomUUID(),query:{}});}catch(value){error=(value as Error).message;}await new Promise(r=>setTimeout(r,100));peer.close();return {result,error,failure};},operation);
  if(operation==='bootstrap')expect(proof.error).toContain('手动切换云端');else expect(proof.result).toMatchObject({status:413,body:{code:'DIRECT_RESPONSE_TOO_LARGE',error:expect.stringContaining('手动切换云端')}});
  expect(proof.failure).toContain('8 MiB');expect(oversized).toBe(1);expect(paths.every(path=>path.startsWith('/api/direct/'))).toBe(true);
 }finally{await browser.close();await vite.close();await manager.close();}
},18000);
