import {createServer as httpServer} from 'node:http';
import {mkdtemp,rm,mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {WebSocketServer} from 'ws';import {chromium} from 'playwright-core';
import {createServer} from 'vite';import {it,expect} from 'vitest';
import {BrowserEngine} from '../src/server/browser/engine';import {BrowserStore} from '../src/server/browser/store';import {BrowserService} from '../src/server/browser/service';
import {bindVerificationSocket} from '../src/server/browser/verification-socket';
import type {BrowserSnapshot} from '../src/shared/browser';

it.each(['host','phone','reconnect'])('operates a real host page without replay and synchronizes verification completed via %s',async(mode)=>{
  let clicks=0;const captures=new Map<string,any>();
  const site=httpServer((req,res)=>{
    if(req.url==='/hit'){res.end(String(++clicks));return;}
    res.setHeader('Content-Type','text/html; charset=utf-8');
    if(req.url?.startsWith('/bing')){res.end('<rss/>');return;}
    if(req.url?.startsWith('/search')){res.end('<h1>Verified synthetic results</h1><a href="https://www.google.com.hk/goto?url=opaque-fixture">Synthetic reference</a>');return;}
    res.end(`<meta name="viewport" content="width=device-width"><style>body{margin:0;font:18px system-ui;color:#26443d;background:#fafbf9;height:2000px}header{padding:20px 24px;border-bottom:1px solid #dde4db}h1{font-size:26px}section{padding:24px}button{background:#397567;color:white;border:0;border-radius:10px;padding:18px 25px;font:inherit}p{line-height:1.8;color:#6c7d72}.space{height:600px;background:linear-gradient(#f9faf8,#e7efe6)}footer{padding:30px;background:#d9e7dd}</style><div style="position:fixed;right:0;top:0;width:40px;height:40px;background:#0000ff;z-index:999"></div><header>M · 连接测试</header><section><h1>主机网页</h1><p>这是合成测试页面，不是真人验证。</p><button id="tap" onclick="fetch('/hit').then(r=>r.text()).then(n=>this.textContent='已点击 '+n+' 次')">轻点测试</button><p>可直接向上滑动查看下方内容。</p></section><div class="space"></div><footer>滚动已到达这里</footer>`);
  });
  await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${(site.address() as any).port}`;
  const dir=await mkdtemp(join(tmpdir(),'butler-live-ui-')),engine=new BrowserEngine({dataDir:dir,allowTestOrigins:[origin]}),store=new BrowserStore(join(dir,'state.sqlite'));
  // Google can finish verification on a regional search host. The full
  // socket -> service -> model handoff must recognize that redirect too.
  const canonical=(s:BrowserSnapshot)=>({...s,url:s.url.replace(origin,s.url.includes('/search')?'https://www.google.com.hk':'https://www.google.com')});
  const service=new BrowserService({store,projectRoot:dir,dataDir:dir,isConfigured:()=>true,engine:{
    navigate:async(id,url)=>canonical(await engine.navigate(id,origin+(url.includes('bing.com')?'/bing':'/sorry/fixture'))),read:async id=>canonical(await engine.read(id)),readSearch:async id=>{const snapshot=await engine.readSearch(id);return snapshot?canonical(snapshot):null;},act:(...a)=>engine.act(...a),download:(...a)=>engine.download(...a),closePage:id=>engine.closePage(id),close:()=>engine.close(),
    verificationInput:(...a)=>engine.verificationInput(...a),verificationStream:(id,frame,error)=>engine.verificationStream(id,value=>{captures.set(value.id,value);frame(value);},error),verificationFrame:id=>engine.verificationFrame(id),verificationRestart:(id)=>engine.verificationRestart(id,origin+'/search?q=fixture'),
  },driverFactory:async()=>({close:async()=>{},decide:async input=>input.searches?.length?{kind:'present',title:'已继续',summary:'Synthetic verification finished',cards:[]}:{kind:'search',query:'fixture'}})});
  const vite=await createServer({cacheDir:join(dir,'vite-cache'),server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
  const sockets=new WebSocketServer({noServer:true});
  vite.httpServer!.on('upgrade',(req,socket,head)=>{if(!req.url?.startsWith('/events?token=render-fixture'))return;sockets.handleUpgrade(req,socket,head,ws=>bindVerificationSocket(ws,service,()=>true));});
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const start=service.start({requestId:randomUUID(),text:'Synthetic connection test',model:'deepseek-v4-flash'});await service.idle();const job=service.get(start.id);
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,deviceScaleFactor:1});
    await page.addInitScript(job=>{(window as any).verificationFixture=job;},job);
    await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as any).port}/tests/fixtures/verification-render.html?live=1`);
    const screen=page.locator('.browser-verification-screen');try{await expect.poll(()=>screen.isEnabled(),{timeout:6000}).toBe(true);}catch(error){console.log('Synthetic UI diagnostics',await page.locator('body').innerText(),{sockets:sockets.clients.size,status:job.status,verification:!!job.verification});throw error;}
    const canvas=page.locator('canvas'),box=(await canvas.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(390);expect(box.height/box.width).toBeCloseTo(800/480,2);
    const hostPage=(engine as any).pages.get(start.id).page;
    const button=await hostPage.locator('#tap').boundingBox(),beforeTapFrame=await canvas.getAttribute('data-frame-id');const began=performance.now();
    // Locator tap waits for the screen to remain enabled while a new frame is decoded.
    await canvas.tap({position:{x:(button.x+40)*box.width/480,y:(button.y+20)*box.height/800}});
    await expect.poll(()=>clicks,{interval:10}).toBe(1);const tapMs=Math.round(performance.now()-began);
    await expect.poll(()=>canvas.getAttribute('data-frame-id'),{interval:10}).not.toBe(beforeTapFrame);const frameMs=Math.round(performance.now()-began);
    await expect.poll(()=>screen.isEnabled()).toBe(true);
    const cdp=await page.context().newCDPSession(page),x=Math.round(box.x+box.width/2),y=Math.round(box.y+box.height*.8);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y-180}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await expect.poll(()=>hostPage.evaluate(()=>scrollY)).toBeGreaterThan(100);
    expect(clicks).toBe(1);
    for(const ws of sockets.clients)ws.terminate();
    await expect.poll(()=>sockets.clients.size).toBe(1);await expect.poll(()=>screen.isEnabled()).toBe(true);expect(clicks).toBe(1);
    const prior=await canvas.getAttribute('data-frame-id');await hostPage.evaluate(()=>scrollTo(0,0));await expect.poll(()=>canvas.getAttribute('data-frame-id')).not.toBe(prior);await expect.poll(()=>screen.isEnabled()).toBe(true);
    await mkdir('output/browser-verification-live',{recursive:true});
    await page.screenshot({path:'output/browser-verification-live/phone.png'});
    const captured=captures.get((await canvas.getAttribute('data-frame-id'))!);
    expect(await sharp(Buffer.from(captured.image.split(',')[1],'base64')).metadata()).toMatchObject({width:480,height:800});
    const pixels=await canvas.evaluate((node:HTMLCanvasElement)=>node.toDataURL());
    const {data}=await sharp(Buffer.from(pixels.split(',')[1],'base64')).extract({left:460,top:20,width:1,height:1}).removeAlpha().raw().toBuffer({resolveWithObject:true});
    expect(data[2]).toBeGreaterThan(220);expect(data[0]).toBeLessThan(30);
    await page.getByRole('button',{name:'键盘',exact:true}).click();await page.getByRole('button',{name:'发送文字',exact:true}).waitFor();
    expect(await page.getByRole('button',{name:'改用 Bing',exact:true}).isVisible()).toBe(true);
    await page.getByRole('button',{name:'键盘',exact:true}).click();
    await page.setViewportSize({width:1024,height:768});
    await expect.poll(async()=>{const r=await canvas.boundingBox();return r!.y+r!.height<768;}).toBe(true);
    await expect.poll(async()=>{const r=await page.locator('dialog > footer').boundingBox();return r!.y+r!.height<=768;}).toBe(true);await page.evaluate(()=>new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));await page.screenshot({path:'output/browser-verification-live/tablet.png'});
    const verificationBegan=performance.now();
    if(mode==='phone'){
      await hostPage.locator('#tap').evaluate((button:HTMLElement)=>{button.onclick=()=>{location.href='/search?q=fixture';};});
      const r=(await canvas.boundingBox())!,b=(await hostPage.locator('#tap').boundingBox())!;
      await canvas.tap({position:{x:(b.x+40)*r.width/480,y:(b.y+20)*r.height/800}});
    }else{
      if(mode==='reconnect')for(const ws of sockets.clients)ws.terminate();
      await hostPage.goto(origin+'/search?q=fixture');
    }
    await expect.poll(()=>page.evaluate(()=>(window as any).verificationUpdatedJob?.status),{timeout:8000}).toBe('queued');
    await expect.poll(()=>page.evaluate(()=>(window as any).verificationClosed)).toBe(true);
    await service.idle();expect(service.get(start.id).verification).toBeUndefined();expect(service.get(start.id).status).toBe('completed');
    const completionMs=Math.round(performance.now()-verificationBegan);
    await writeFile(`output/browser-verification-live/local-metrics-${mode}.json`,JSON.stringify({synthetic:true,tapDispatchMs:tapMs,paintUpdateMs:frameMs,completionMs,completionMode:mode,phoneViewport:[390,844],tabletViewport:[1024,768],oneTap:clicks===1,swipe:true,reconnectNoReplay:true},null,2));
  }finally{await browser.close();for(const ws of sockets.clients)ws.terminate();sockets.close();await vite.close();await service.close();store.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));await rm(dir,{recursive:true,force:true});}
// Engine and display use separate Chrome processes, each with a 30-second exit grace period.
},90000);
