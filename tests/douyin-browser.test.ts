import {afterAll,beforeAll,expect,it} from 'vitest';
import {chromium,webkit,devices,type Browser,type BrowserContext,type Page} from 'playwright-core';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer,type Server} from 'node:http';
import {createServer as viteServer,type ViteDevServer} from 'vite';
import {WebSocketServer} from 'ws';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {OwnedBrowserSource} from '../src/server/browser/standalone/source-core';
import {DailyChromeBrowserService} from '../src/server/browser/daily-chrome/service';
import {DailyChromeHost} from '../src/server/browser/daily-chrome/host';
import {LocalBrowserBackend} from '../src/server/browser/local-only';
import {bindBrowserSocket} from '../src/server/browser/stream/socket';
import {chromeSurfaceAssetHeaders} from '../src/server/chrome-surface-assets';
import {collectionHome,type CollectionsPage} from '../src/shared/collections';
import {douyinHome,douyinTab,isDouyinPage} from '../src/client/douyin/page';

let root:string,origin:string,api:Server,stream:WebSocketServer,vite:ViteDevServer,browser:Browser,context:BrowserContext;
let source:OwnedBrowserSource,backend:LocalBrowserBackend,store:Store,closeApp:()=>Promise<void>;
let original:Page,opens=0,loads=0,verification=false;
const fixture=`<!doctype html><html><head><meta charset="utf-8"><title>短视频测试</title>
<style>html,body{height:100%;margin:0}main{height:80vh}video{width:100%;height:100%;background:#111}</style></head>
<body><h2 id="item"></h2><main><video id="clip" playsinline loop controls></video></main>
<script>let index=1;function render(){document.querySelector('h2').textContent='测试视频 '+index;clip.src='/clip-'+index+'.mp4';clip.play().catch(()=>{});}
document.addEventListener('keydown',e=>{if(e.key==='ArrowDown'||e.key==='ArrowUp'){index+=e.key==='ArrowDown'?1:-1;render();}});render();</script></body></html>`;

beforeAll(async()=>{
  root=await mkdtemp(join(tmpdir(),'cloustra-douyin-'));
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--autoplay-policy=no-user-gesture-required']});
  context=await browser.newContext();
  const clip=await readFile('tests/fixtures/daily-chrome/synthetic-av.mp4');
  // The only site served in this disposable host is a synthetic document and AV file.
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==new URL(douyinHome).origin)return route.abort();
    if(url.pathname==='/'){loads++;return route.fulfill({contentType:'text/html; charset=utf-8',body:verification?'<title>验证码中间页</title><main></main>':fixture});}
    if(url.pathname==='/user/self')return route.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html><meta charset="utf-8"><title>我的收藏</title>
      <main><ul data-e2e="user-favorite-list">
        <li data-e2e-vid="7471234567"><a href="/video/7471234567"><span data-e2e="video-desc">杭州周末的咖啡店</span></a></li>
        <li><a href="/video/7471234568"><span>西安城墙散步</span></a></li><li data-e2e="recommend-list"><a href="/video/7440000000">推荐作品</a></li>
        <p>没有更多了</p></ul></main>`});
    if(/^\/video\/747123456[78]$/.test(url.pathname))return route.fulfill({contentType:'text/html; charset=utf-8',body:'<meta charset="utf-8"><title>收藏作品原页 - 抖音</title><h1>收藏作品原页</h1>'});
    if(/^\/clip-\d+\.mp4$/.test(url.pathname))return route.fulfill({contentType:'video/mp4',body:clip});
    return route.fulfill({status:404,body:''});
  });
  source=new OwnedBrowserSource({openContext:async()=>context,onPage:(_id,page)=>{opens++;original=page;}});
  await source.start();
  backend=new LocalBrowserBackend(new DailyChromeBrowserService(new DailyChromeHost(source),{source:'native-browser'}));
  store=new Store(join(root,'state.sqlite'));
  const app=createApp({store,dataDir:root,projectRoot:root,chromeBrowser:backend,adapter:new CodexAdapter({codexHome:join(root,'codex')}),
    token:'fixture-token',credentialConfigured:false,runtime:{send:async()=>{throw Error('No agent messages');},stop:async()=>{},close:async()=>{}}});
  closeApp=()=>app.locals.closeUploadTransfers();
  api=createServer(app);
  await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));
  const target='http://127.0.0.1:'+(api.address() as {port:number}).port;
  stream=new WebSocketServer({noServer:true});
  vite=await viteServer({cacheDir:join(root,'vite'),optimizeDeps:{entries:['index.html','tests/fixtures/workflow-console.html'],include:['@noble/hashes/sha2.js','@noble/hashes/utils.js','fflate','pdfjs-dist/legacy/build/pdf.mjs']},
    plugins:[{name:'production-surface-headers',configureServer(server){server.middlewares.use((req,res,next)=>{
      const headers=chromeSurfaceAssetHeaders(req.url??'');if(headers)for(const [name,value] of Object.entries(headers))res.setHeader(name,value);next();
    });}}],server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':{target,changeOrigin:false}}},logLevel:'silent'});
  await vite.listen();
  vite.httpServer!.on('upgrade',(req,socket,head)=>{
    if(new URL(req.url??'/','http://localhost').pathname==='/events')stream.handleUpgrade(req,socket,head,ws=>bindBrowserSocket(ws,backend,{kind:'local'},()=>true));
  });
  origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
},60000);

afterAll(async()=>{
  for(const ws of stream?.clients??[])ws.terminate();
  stream?.close();await vite?.close();api?.closeAllConnections();
  if(api)await new Promise<void>(done=>api.close(()=>done()));
  await backend?.close();await source?.close();await browser?.close();await closeApp?.();store?.close();
  if(root)await rm(root,{recursive:true,force:true,maxRetries:3});
},30000);

it('only reuses an authorized Douyin website tab',()=>{
  const row={tabId:'a',documentId:'doc',title:'',leaseId:'lease',loading:false,url:douyinHome};
  expect(isDouyinPage('https://www.douyin.com.invalid/')).toBe(false);
  expect(isDouyinPage('https://someone@douyin.com/')).toBe(false);
  expect(douyinTab([row,{...row,tabId:'b'}],'a')).toEqual(row);
  expect(douyinTab([{...row,leaseId:undefined},{...row,interaction:{isController:false,controlled:true,canReclaim:true}}],null)).toBeUndefined();
});

it('opens from the market, plays three clips inline with audio, pauses and restores the same host page',async()=>{
  const page=await browser.newPage({viewport:{width:1200,height:850},hasTouch:true});
  page.setDefaultTimeout(12000);
  try{
    await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&applications=1');
    const welcome=page.getByRole('button',{name:'稍后设置',exact:true});
    await page.addLocatorHandler(welcome,()=>welcome.click());
    const open=()=>page.getByRole('button',{name:'打开抖音',exact:true}).click();
    await open();
    const app=page.getByRole('main',{name:'抖音网页版'}),screen=app.frameLocator('iframe[title="主机 Chrome 网页"]');
    const video=screen.locator('video');
    expect(await app.getByRole('tablist').count()).toBe(0);
    const verify=async(index:number)=>{
      await screen.getByRole('heading',{name:'测试视频 '+index,exact:true}).waitFor();
      await expect.poll(()=>video.evaluate(v=>{
        const media=v as HTMLVideoElement&{webkitAudioDecodedByteCount:number};
        return media.currentTime>0&&!media.paused&&!media.muted&&media.videoWidth>0&&media.webkitAudioDecodedByteCount>0;
      }),{timeout:12000}).toBe(true);
    };
    await verify(1);await video.hover();await page.mouse.wheel(0,420);await verify(2);
    await page.setViewportSize({width:390,height:780});
    const box=(await video.boundingBox())!,x=box.x+box.width/2,y=box.y+box.height/2;
    const input=await page.context().newCDPSession(page);
    await input.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    await input.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y-85}]});
    await input.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await input.detach();
    await verify(3);
    const creations=opens,loaded=loads;
    await page.getByRole('button',{name:'返回集市',exact:true}).filter({visible:true}).first().click();
    await expect.poll(()=>original.locator('video').evaluate(v=>(v as HTMLVideoElement).paused)).toBe(true);
    await open();await screen.getByRole('heading',{name:'测试视频 3',exact:true}).waitFor();
    expect(opens).toBe(creations);expect(loads).toBe(loaded);
    await page.goBack();await page.getByRole('button',{name:'打开抖音',exact:true}).waitFor();
    await open();await screen.getByRole('heading',{name:'测试视频 3',exact:true}).waitFor();
    await app.getByRole('button',{name:'刷新',exact:true}).click();
    await expect.poll(()=>loads).toBe(loaded+1);
    await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&applications=1&douyin=1');
    await page.getByRole('main',{name:'抖音网页版'}).waitFor();
    expect(opens).toBe(creations);
  }finally{await page.close();}
},70000);


it('shows the official verification step and a return to the market on a phone-sized WebKit page',async()=>{
  const mobile=await webkit.launch();
  const page=await mobile.newPage({...devices['iPhone 13']});
  try{
    verification=true;
    await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&applications=1&douyin=1');
    const welcome=page.getByRole('button',{name:'稍后设置',exact:true});
    await page.addLocatorHandler(welcome,()=>welcome.click());
    const app=page.getByRole('main',{name:'抖音网页版'});await app.waitFor();
    const reload=app.getByRole('button',{name:'刷新',exact:true});
    await expect.poll(()=>reload.isEnabled(),{timeout:10000}).toBe(true);
    // The retained source is still on the last document until the user refreshes it.
    await reload.click();
    const help=app.getByRole('link',{name:'在本设备打开抖音官网'});
    await help.waitFor({timeout:12000});expect(await help.getAttribute('href')).toBe(douyinHome);
    expect(await app.getByText(/抖音要求本人完成网页验证/).isVisible()).toBe(true);
    verification=false;await reload.click();
    const video=app.frameLocator('iframe[title="主机 Chrome 网页"]').locator('video');
    await expect.poll(()=>video.evaluate(v=>(v as HTMLVideoElement).readyState),{timeout:12000}).toBeGreaterThanOrEqual(2);
    await video.evaluate(v=>(v as HTMLVideoElement).play());
    await expect.poll(()=>video.evaluate(v=>{
      const media=v as HTMLVideoElement&{audioTracks?:{length:number}};
      return media.currentTime>0&&media.videoWidth>0&&!media.muted&&(media.audioTracks?.length??0)>0;
    }),{timeout:10000}).toBe(true);
    await page.getByRole('button',{name:'返回集市',exact:true}).filter({visible:true}).first().click();
    await page.getByRole('button',{name:'打开抖音',exact:true}).waitFor();
  }finally{verification=false;await mobile.close();}
},35000);

it('syncs actual leased collection pages from the market, deduplicates them, and opens the saved original from a trip city',async()=>{
  const page=await browser.newPage({viewport:{width:1240,height:860}});
  page.setDefaultTimeout(15000);
  try{
    await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&applications=1');
    const welcome=page.getByRole('button',{name:'稍后设置',exact:true});
    await page.addLocatorHandler(welcome,()=>welcome.click());
    await page.getByRole('button',{name:'打开我的收藏',exact:true}).click();
    const library=page.getByRole('main',{name:'我的收藏'}),sync=library.getByRole('button',{name:'同步抖音收藏',exact:true});
    await sync.click();
    await library.getByText(/新增 2 条/).waitFor({timeout:35000});
    const saved=await (await page.request.get(origin+'/api/collections')).json() as CollectionsPage;
    expect(saved.sync).toMatchObject({coverage:'end',recognized:2,skipped:0});
    expect(saved.items.map(i=>i.city).sort()).toEqual(['杭州','西安']);expect(await original.url()).toBe(collectionHome);
    await sync.click();await library.getByText(/已有 2 条/).waitFor({timeout:35000});
    const card=library.getByRole('article',{name:'杭州周末的咖啡店'});
    await card.getByRole('button',{name:'稍后看',exact:true}).click();
    await card.getByRole('button',{name:'已加入稍后看'}).waitFor();
    await library.getByLabel('状态',{exact:true}).selectOption('later');
    await expect.poll(()=>library.getByRole('article').count()).toBe(1);
    await library.getByRole('button',{name:'小镇集市'}).click();
    const token=(await (await page.request.get(origin+'/api/bootstrap')).json()).csrfToken;
    const response=await page.request.post(origin+'/api/itinerary',{headers:{'X-Butler-Token':token,Origin:origin},data:{requestId:crypto.randomUUID(),change:{kind:'save',sourceId:'ctrip',fields:{title:'北京 → 杭州',start:'2026-07-01',time:'',end:'',location:''}}}});
    expect(response.ok()).toBe(true);
    await page.getByRole('button',{name:'打开我的行程',exact:true}).click();
    await page.getByRole('button',{name:'城市收藏',exact:true}).click();
    const city=page.getByRole('main',{name:'城市收藏'});
    await city.getByRole('heading',{name:'杭州的收藏'}).waitFor();
    await page.setViewportSize({width:390,height:780});
    await city.getByRole('button',{name:'查看原作',exact:true}).click();
    const player=page.getByRole('main',{name:'抖音网页版'});
    await player.frameLocator('iframe[title="主机 Chrome 网页"]').getByRole('heading',{name:'收藏作品原页'}).waitFor();
    expect(original.url()).toBe('https://www.douyin.com/video/7471234567');
    await player.getByRole('button',{name:'返回城市收藏'}).click();
    await city.getByRole('article',{name:'杭州周末的咖啡店'}).waitFor();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  }finally{await page.close();}
},115000);
