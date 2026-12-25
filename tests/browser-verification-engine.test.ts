import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {createServer, type Server, type ServerResponse} from 'node:http';
import {mkdtemp, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import type {Page} from 'playwright-core';
import {BrowserEngine, verificationPageKind} from '../src/server/browser/engine.js';

describe('verification URL boundary',()=>{
  it.each([
    ['https://www.google.com/sorry/index','challenge'],['https://google.com/sorry','challenge'],['https://www.google.com/search?q=test','results'],
    ['http://www.google.com/sorry',null],['https://www.google.com:444/sorry',null],['https://google.com.evil.example/sorry',null],
    ['https://accounts.google.com/sorry',null],['https://user:secret@google.com/sorry',null],['https://google.com/sorry-other',null],
    ['https://google.com/search/extra',null],['https://google.com/',null],['file:///sorry',null],['not a url',null],
  ])('classifies %s without expanding the Google boundary', (url,expected)=>{expect(verificationPageKind(url!)).toBe(expected);});
});

describe('human-only verification browser frames',()=>{
  let server:Server, iframeServer:Server, engine:BrowserEngine, directory:string, origin:string, iframeOrigin:string;
  let clicks=0, iframeClicks=0, outsideHits=0, scrolls=0;
  let pendingNavigation:ServerResponse|undefined;
  let pendingFont:ServerResponse|undefined;
  let navigationStarted:()=>void=()=>{};
  const jobs=new Set<string>();
  const open=async(name:string,path='/sorry/interactive')=>{
    jobs.add(name);const snapshot=await engine.navigate(name,`${origin}${path}`);
    const page=(engine as unknown as {pages:Map<string,{page:Page}>}).pages.get(name)!.page;
    await page.waitForLoadState('load');return snapshot;
  };
  // Assertion failures must never print an image payload, even for this synthetic fixture.
  const inputOutcome=(...args:Parameters<BrowserEngine['verificationInput']>)=>engine.verificationInput(...args).then(()=> 'accepted');
  beforeAll(async()=>{
    iframeServer=createServer((q,r)=>{
      if(q.url==='/hit'){iframeClicks++;r.end();return;}
      r.setHeader('Content-Type','text/html');r.end('<style>body{margin:0}button{width:180px;height:80px}</style><button onclick="fetch(\'/hit\')">Fixture iframe control</button>');
    });
    await new Promise<void>(r=>iframeServer.listen(0,'127.0.0.1',r));
    iframeOrigin=`http://127.0.0.1:${(iframeServer.address() as {port:number}).port}`;
    server=createServer((q,r)=>{
      const u=new URL(q.url!,'http://fixture');
      if(u.pathname==='/hit'){clicks++;r.end();return;}
      if(u.pathname==='/scrolled'){scrolls++;r.end();return;}
      if(u.pathname==='/sorry/slow-response'){pendingNavigation=r;navigationStarted();return;}
      if(u.pathname==='/slow-font.woff2'){pendingFont=r;return;}
      if(u.pathname==='/outside'){outsideHits++;r.end('<h1>Outside verification</h1>');return;}
      r.setHeader('Content-Type','text/html');
      if(u.pathname==='/search'){r.end('<h1>Fixture verification complete</h1>');return;}
      r.end(`<title>Human verification fixture</title><style>body{margin:0;height:2000px}button,input,a,iframe{position:absolute}button,input,a{left:10px;width:180px;height:40px}iframe{left:210px;top:10px;width:190px;height:90px;border:0}#tap{top:10px}input{top:70px}#complete{top:130px}#escape{top:190px}#slow{top:250px}#echo{position:absolute;top:400px}</style>
        <button id="tap" onclick="fetch('/hit')">Fixture control</button><input aria-label="Fixture text" oninput="document.getElementById('echo').textContent=this.value"><a id="complete" href="/search?q=fixture">Complete fixture</a><a id="escape" href="/outside">Outside</a><a id="slow" href="/sorry/slow-response">Slow fixture navigation</a><p id="echo"></p><iframe src="${iframeOrigin}/control"></iframe><script>addEventListener('scroll',()=>fetch('/scrolled'))</script>`);
    });
    await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
    origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
    directory=await mkdtemp(join(tmpdir(),'butler-verification-test-'));
    engine=new BrowserEngine({dataDir:directory,allowTestOrigins:[origin,iframeOrigin]});
  },20000);
  afterEach(async()=>{vi.restoreAllMocks();pendingFont?.end();pendingFont=undefined;await Promise.all([...jobs].map(job=>engine.closePage(job)));jobs.clear();pendingNavigation?.end();pendingNavigation=undefined;});
  afterAll(async()=>{await engine?.close();server?.closeAllConnections();iframeServer?.closeAllConnections();await Promise.all([new Promise<void>(r=>server?.close(()=>r())),new Promise<void>(r=>iframeServer?.close(()=>r()))]);await rm(directory,{recursive:true,force:true});});

  it('reads completed search links in one evaluation without controls, secrets or another DNS lookup',async()=>{
    await open('light-read');const state=(engine as any).pages.get('light-read'),page=state.page as Page;
    expect(await engine.readSearch('light-read')).toBeNull();
    await page.goto(`${origin}/search?q=fixture`);
    await page.evaluate(()=>{document.body.innerHTML='<title>Public results</title><input value="private-value"><p hidden>hidden-value</p><p contenteditable>editable-value</p><p>Public read-secret</p>'+Array.from({length:130},()=>'<button>Navigation</button>').join('')+'<a href="https://www.google.com.hk/goto?url=opaque-fixture"><h3>Observed result</h3></a>';});
    (engine as any).secrets.add('read-secret');
    vi.spyOn((engine as any).policy,'validate').mockRejectedValue(new Error('DNS unavailable'));
    const snapshot=await engine.readSearch('light-read');
    expect(snapshot!.elements).toHaveLength(1);expect(snapshot!.elements[0].href).toContain('/goto?url=opaque-fixture');
    expect(snapshot!.text).toContain('Public [redacted]');expect(JSON.stringify(snapshot)).not.toMatch(/private-value|hidden-value|editable-value|read-secret/);
    expect(state.observed.has(snapshot!.elements[0].id)).toBe(false);
    await expect(engine.act('light-read',{snapshotId:snapshot!.id,fields:{},clickId:snapshot!.elements[0].id})).rejects.toMatchObject({status:409});
  });
  it('rejects a navigation race during a lightweight result read',async()=>{
    await open('read-race');const page=(engine as any).pages.get('read-race').page as Page;
    await page.goto(`${origin}/search?q=fixture`);
    const evaluate=page.evaluate.bind(page);
    vi.spyOn(page,'evaluate').mockImplementationOnce(async(fn:any,args:any)=>{const data=await evaluate(fn,args);await evaluate(()=>history.replaceState({},'', '/sorry/new'));return data;});
    await expect(engine.readSearch('read-race')).rejects.toMatchObject({status:409});
    expect(await engine.readSearch('read-race')).toBeNull();
  });

  it('pushes painted changes and acknowledges human input without waiting for navigation or a screenshot',async()=>{
    await open('live');const frames:Array<{id:string;image:string;pageKind?:string}>=[];
    const errors:unknown[]=[];
    const live=await engine.verificationStream('live',frame=>frames.push(frame),error=>errors.push(error));
    try{
      await expect.poll(()=>frames.length).toBeGreaterThan(0);
      const page=(engine as unknown as {pages:Map<string,{page:Page}>}).pages.get('live')!.page;
      const before=frames.at(-1)!.id;
      await page.evaluate(()=>{document.body.style.background='rgb(50,100,150)';});
      await expect.poll(()=>frames.at(-1)!.id!==before).toBe(true);
      const hits=clicks;
      await live.input({frameId:frames.at(-1)!.id,action:{kind:'click',x:30,y:25}});
      await expect.poll(()=>clicks).toBe(hits+1);
      const start=performance.now();
      await live.input({frameId:frames.at(-1)!.id,action:{kind:'click',x:30,y:265}});
      expect(performance.now()-start).toBeLessThan(1000);
      await expect.poll(()=>!!pendingNavigation).toBe(true);
      pendingNavigation?.end('<h1>New synthetic page</h1>');pendingNavigation=undefined;
      await page.waitForURL('**/sorry/slow-response');
      await expect(live.input({frameId:before,action:{kind:'click',x:30,y:25}})).rejects.toMatchObject({status:409});
      expect(errors.length).toBe(0);
    }finally{await live.close();}
  },15000);
  it('releases the task after a stalled stream initialization and discards a late opening',async()=>{
    await open('init-timeout');
    const page=(engine as unknown as {pages:Map<string,{page:Page}>}).pages.get('init-timeout')!.page;
    const context=page.context(),original=context.newCDPSession.bind(context);
    let release!:(value:any)=>void;
    vi.spyOn(context,'newCDPSession').mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    let delivered=0;const initializing=engine.verificationStream('init-timeout',()=>{delivered++;},()=>{});
    await expect(initializing).rejects.toMatchObject({status:502});
    const current=await engine.verificationFrame('init-timeout');expect(current.width).toBe(480);
    release(await original(page));await new Promise(r=>setTimeout(r,150));
    expect(delivered).toBe(0);
  },12000);
  it('streams the exact viewport dimensions even when the headless window has a different size',async()=>{
    await open('stream-size');let latest:any;
    const page=(engine as unknown as {pages:Map<string,{page:Page}>}).pages.get('stream-size')!.page;
    const live=await engine.verificationStream('stream-size',frame=>{latest=frame;},()=>{});
    try{
      await page.evaluate(()=>{document.body.style.background='rgb(70,80,90)';});
      await new Promise(r=>setTimeout(r,250));
      const meta=await sharp(Buffer.from(latest.image.split(',')[1],'base64')).metadata();
      expect(latest.width).toBe(480);expect(latest.height).toBe(800);
      expect(meta.width).toBe(480);expect(meta.height).toBe(800);
    }finally{await live.close();}
  });
  it('keeps viewport pixels and click coordinates aligned after reconnecting a scrolled page',async()=>{
    await open('reconnect-pixels');const page=(engine as any).pages.get('reconnect-pixels').page as Page;
    await page.evaluate(()=>{document.body.innerHTML='<header style="height:100px;background:blue">Fixture top</header>';document.body.style.cssText='margin:0;height:2000px;background:red';});
    let latest:any;let live=await engine.verificationStream('reconnect-pixels',frame=>{latest=frame;},()=>{});
    try{
      await page.evaluate(()=>scrollTo(0,650));await new Promise(r=>setTimeout(r,150));await live.close();
      live=await engine.verificationStream('reconnect-pixels',frame=>{latest=frame;},()=>{});
      const before=latest.id;await page.evaluate(()=>scrollTo(0,0));await expect.poll(()=>latest.id!==before).toBe(true);
      await new Promise(r=>setTimeout(r,150));
      const {data}=await sharp(Buffer.from(latest.image.split(',')[1],'base64')).extract({left:400,top:30,width:1,height:1}).removeAlpha().raw().toBuffer({resolveWithObject:true});
      expect(data[2]).toBeGreaterThan(220);expect(data[0]).toBeLessThan(30);
    }finally{await live.close();}
  });

  it('stops delivery and rejects controls after a live window closes',async()=>{
    await open('live-close');let frames=0;let last='';
    const live=await engine.verificationStream('live-close',frame=>{frames++;last=frame.id;},()=>{});
    await live.close();const before=frames;
    const page=(engine as unknown as {pages:Map<string,{page:Page}>}).pages.get('live-close')!.page;
    await page.evaluate(()=>{document.body.style.background='blue';});
    await expect(live.input({frameId:last,action:{kind:'click',x:20,y:20}})).rejects.toMatchObject({status:410});
    await new Promise(r=>setTimeout(r,120));expect(frames).toBe(before);
  });

  it('returns a memory-only viewport JPEG and invalidates ordinary snapshots',async()=>{
    const snapshot=await open('frame');
    const frame=await engine.verificationFrame('frame');
    expect(frame.id).toBeTruthy();expect(frame.image.startsWith('data:image/jpeg;base64,')).toBe(true);
    const metadata=await sharp(Buffer.from(frame.image.split(',')[1],'base64')).metadata();
    expect(metadata.format).toBe('jpeg');expect(metadata.width).toBe(480);expect(metadata.height).toBe(800);
    expect(frame.width).toBe(480);expect(frame.height).toBe(800);
    expect(await readdir(join(directory,'browser'))).toEqual(['profile']);
    await expect(engine.act('frame',{snapshotId:snapshot.id,fields:{},clickId:snapshot.elements.find(e=>e.label==='Fixture control')!.id})).rejects.toMatchObject({status:409});
  },20000);

  it('shows the visible page while a web font is still loading',async()=>{
    await open('slow-font');
    const page=(engine as unknown as {pages:Map<string,{page:Page}>}).pages.get('slow-font')!.page;
    await page.evaluate(()=>{
      const style=document.createElement('style');
      style.textContent="@font-face{font-family:Slow;src:url('/slow-font.woff2');font-display:swap}body{font-family:Slow,sans-serif}";
      document.head.append(style);void document.fonts.load('16px Slow').catch(()=>{});
    });
    await expect.poll(()=>!!pendingFont).toBe(true);
    const started=performance.now();
    const frame=await engine.verificationFrame('slow-font');
    expect(performance.now()-started).toBeLessThan(1500);
    expect(frame.width).toBe(480);expect(frame.image.startsWith('data:image/jpeg;base64,')).toBe(true);
  },10000);

  it('captures the scrolled viewport so shown pixels still match human click coordinates',async()=>{
    await open('scrolled-pixels');await engine.verificationFrame('scrolled-pixels');
    const page=(engine as unknown as {pages:Map<string,{page:Page}>}).pages.get('scrolled-pixels')!.page;
    await page.evaluate(()=>{
      document.body.style.background='#ff0000';
      const target=document.querySelector<HTMLElement>('#tap')!;
      target.style.cssText='position:absolute;left:10px;top:700px;width:180px;height:100px;background:#0000ff;border:0;color:transparent';
      window.scrollTo(0,650);
    });
    await page.waitForFunction(()=>scrollY===650);
    const frame=await engine.verificationFrame('scrolled-pixels');
    const {data}=await sharp(Buffer.from(frame.image.split(',')[1],'base64')).extract({left:30,top:70,width:1,height:1}).removeAlpha().raw().toBuffer({resolveWithObject:true});
    expect(data[2]).toBeGreaterThan(220);expect(data[0]).toBeLessThan(30);
    const before=clicks;
    await engine.verificationInput('scrolled-pixels',{frameId:frame.id,action:{kind:'click',x:30,y:70}});
    await expect.poll(()=>clicks).toBe(before+1);
  });

  it('does not block an already rendered verification page on another DNS lookup',async()=>{
    await open('dns-independent');await engine.verificationFrame('dns-independent');
    const policy=(engine as unknown as {policy:{validate:(value:string)=>Promise<unknown>}}).policy;
    vi.spyOn(policy,'validate').mockRejectedValue(new Error('temporary DNS failure'));
    const frame=await engine.verificationFrame('dns-independent');
    expect(frame.width).toBe(480);
  });

  it('relaunches the persistent browser after the host browser process closes',async()=>{
    await open('browser-recovery');
    const page=(engine as unknown as {pages:Map<string,{page:Page}>}).pages.get('browser-recovery')!.page;
    await page.context().close();
    const frame=await engine.verificationRestart('browser-recovery',`${origin}/search?q=fixture`);
    expect(frame.pageKind).toBe('results');expect(frame.width).toBe(480);
  },15000);
  it('recovers the same browser session at its search URL without replaying input',async()=>{
    await open('recover');const before=await engine.verificationFrame('recover');const hits=clicks;
    await engine.navigate('recover',`${origin}/outside`);
    const frame=await engine.verificationRestart('recover',`${origin}/search?q=fixture`);
    expect(frame.width).toBe(480);expect(frame.id).not.toBe(before.id);expect(clicks).toBe(hits);
    await expect(engine.verificationRestart('recover',`${origin}/outside`)).rejects.toMatchObject({status:403});
    await expect(inputOutcome('recover',{frameId:before.id,action:{kind:'click',x:20,y:20}})).rejects.toMatchObject({status:409});
  });
  it('reopens a lost page only on explicit recovery and still restricts its URL',async()=>{
    await open('recover-closed');await engine.closePage('recover-closed');
    await expect(engine.verificationFrame('recover-closed')).rejects.toMatchObject({status:410});
    await expect(engine.verificationRestart('recover-closed',`${origin}/outside`)).rejects.toMatchObject({status:403});
    const frame=await engine.verificationRestart('recover-closed',`${origin}/search?q=fixture`);
    expect(frame.width).toBe(480);
  });

  it('dispatches one coordinate click through a cross-origin iframe and rejects replay',async()=>{
    await open('iframe');const frame=await engine.verificationFrame('iframe');const before=iframeClicks;
    const next=await engine.verificationInput('iframe',{frameId:frame.id,action:{kind:'click',x:240,y:35}});
    expect(next.id).not.toBe(frame.id);await expect.poll(()=>iframeClicks).toBe(before+1);
    await expect(inputOutcome('iframe',{frameId:frame.id,action:{kind:'click',x:240,y:35}})).rejects.toMatchObject({status:409});
    expect(iframeClicks).toBe(before+1);
  });

  it('keeps an unchanged passive frame clickable exactly once',async()=>{
    await open('unchanged');const frame=await engine.verificationFrame('unchanged');const before=clicks;
    const fresh=await engine.verificationFrame('unchanged');
    expect(fresh.image===frame.image).toBe(true);expect(fresh.id).toBe(frame.id);
    const next=await engine.verificationInput('unchanged',{frameId:frame.id,action:{kind:'click',x:40,y:30}});
    expect(next.id).not.toBe(frame.id);await expect.poll(()=>clicks).toBe(before+1);
    await expect(inputOutcome('unchanged',{frameId:frame.id,action:{kind:'click',x:40,y:30}})).rejects.toMatchObject({status:409});
    expect(clicks).toBe(before+1);
  });

  it('replaces the receipt when a cross-origin fixture changes without navigation',async()=>{
    await open('replacement');const frame=await engine.verificationFrame('replacement');const before=iframeClicks;
    const page=(engine as unknown as {pages:Map<string,{page:Page}>}).pages.get('replacement')!.page;
    const iframe=page.frames().find(value=>value.url().startsWith(iframeOrigin))!;
    await iframe.evaluate(()=>{const button=document.querySelector('button')!;button.textContent='Replacement fixture control';button.style.backgroundColor='orange';});
    const fresh=await engine.verificationFrame('replacement');
    expect(fresh.image===frame.image).toBe(false);expect(fresh.id).not.toBe(frame.id);
    await expect(inputOutcome('replacement',{frameId:frame.id,action:{kind:'click',x:240,y:35}})).rejects.toMatchObject({status:409});
    expect(iframeClicks).toBe(before);
    await engine.verificationInput('replacement',{frameId:fresh.id,action:{kind:'click',x:240,y:35}});
    await expect.poll(()=>iframeClicks).toBe(before+1);
  });

  it('returns an ordinary human click promptly without waiting for nonexistent navigation',async()=>{
    await open('latency');const frame=await engine.verificationFrame('latency');const before=clicks;
    const started=performance.now();
    await engine.verificationInput('latency',{frameId:frame.id,action:{kind:'click',x:40,y:30}});
    const elapsed=performance.now()-started;
    console.info(`Synthetic verification click: ${Math.round(elapsed)} ms`);
    await expect.poll(()=>clicks).toBe(before+1);
    expect(elapsed).toBeLessThan(900);
  });

  it('rejects expired and changed-URL frame receipts without dispatch and renews expired frames',async()=>{
    await open('stale');let frame=await engine.verificationFrame('stale');const before=clicks;
    const now=Date.now();vi.spyOn(Date,'now').mockReturnValue(now+31000);
    await expect(inputOutcome('stale',{frameId:frame.id,action:{kind:'click',x:40,y:30}})).rejects.toMatchObject({status:409});
    const renewed=await engine.verificationFrame('stale');expect(renewed.id).not.toBe(frame.id);
    vi.restoreAllMocks();frame=await engine.verificationFrame('stale');
    const page=(engine as unknown as {pages:Map<string,{page:Page}>}).pages.get('stale')!.page;
    await page.evaluate(()=>history.replaceState({},'', '/sorry/changed'));
    await expect(inputOutcome('stale',{frameId:frame.id,action:{kind:'click',x:40,y:30}})).rejects.toMatchObject({status:409});
    expect(clicks).toBe(before);
  });

  it('preflights malformed and out-of-bounds input without consuming a valid receipt',async()=>{
    await open('invalid');const frame=await engine.verificationFrame('invalid');const before=clicks;
    const actions=[{kind:'click',x:-1,y:20},{kind:'click',x:480,y:20},{kind:'click',x:20,y:800},{kind:'click',x:NaN,y:20},{kind:'click',x:'20',y:20},{kind:'key',key:'Control+L'},{kind:'text',text:''},{kind:'text',text:'x'.repeat(2001)},{kind:'text',text:'\ud800'},{kind:'scroll',deltaY:Infinity},{kind:'scroll',deltaY:2001},{kind:'scroll',deltaY:0},{kind:'unknown'}];
    for(const action of actions)await expect(inputOutcome('invalid',{frameId:frame.id,action} as never)).rejects.toMatchObject({status:400});
    expect(clicks).toBe(before);
    await engine.verificationInput('invalid',{frameId:frame.id,action:{kind:'click',x:40,y:30}});
    await expect.poll(()=>clicks).toBe(before+1);
  });

  it('supports human keyboard text and redacts its echoes from ordinary observations',async()=>{
    await open('text');let frame=await engine.verificationFrame('text');
    frame=await engine.verificationInput('text',{frameId:frame.id,action:{kind:'click',x:40,y:90}});
    const secret='human-only-value-92741';
    await engine.verificationInput('text',{frameId:frame.id,action:{kind:'text',text:secret}});
    const snapshot=await engine.read('text');expect(snapshot.text).toContain('[redacted]');expect(JSON.stringify(snapshot)).not.toContain(secret);
    frame=await engine.verificationFrame('text');frame=await engine.verificationInput('text',{frameId:frame.id,action:{kind:'key',key:'Shift+Tab'}});
    const before=clicks;await engine.verificationInput('text',{frameId:frame.id,action:{kind:'key',key:'Enter'}});
    await expect.poll(()=>clicks).toBe(before+1);
  },10000);

  it('hides input text from browser transport errors and consumes the uncertain action',async()=>{
    await open('text-error');const frame=await engine.verificationFrame('text-error');const secret='private text & transport-729';
    // Inject only the external transport failure; retain the real engine, page, receipt and secret handling.
    const page=(engine as unknown as {pages:Map<string,{page:Page}>}).pages.get('text-error')!.page;
    vi.spyOn(page.keyboard,'insertText').mockRejectedValueOnce(new Error(`transport ${secret} ${encodeURIComponent(secret)}`));
    const error=await inputOutcome('text-error',{frameId:frame.id,action:{kind:'text',text:secret}}).catch(value=>({status:value.status,message:value.message}));
    expect(error).toMatchObject({status:502});expect(JSON.stringify(error)).not.toContain(secret);expect(JSON.stringify(error)).not.toContain(encodeURIComponent(secret));
    await expect(inputOutcome('text-error',{frameId:frame.id,action:{kind:'text',text:secret}})).rejects.toMatchObject({status:409});
  });

  it('scrolls the real page once using the human-supplied delta',async()=>{
    await open('scroll');const frame=await engine.verificationFrame('scroll');const before=scrolls;
    await engine.verificationInput('scroll',{frameId:frame.id,action:{kind:'scroll',deltaY:500}});
    await expect.poll(()=>scrolls).toBeGreaterThan(before);
  });

  it('allows a fresh search result frame after completion and refuses further input',async()=>{
    await open('complete');const frame=await engine.verificationFrame('complete');
    const done=await engine.verificationInput('complete',{frameId:frame.id,action:{kind:'click',x:40,y:140}});
    expect(done.image.startsWith('data:image/jpeg;base64,')).toBe(true);
    await expect(inputOutcome('complete',{frameId:done.id,action:{kind:'click',x:40,y:30}})).rejects.toMatchObject({status:403});
    expect((await engine.read('complete')).text).toContain('Fixture verification complete');
  });

  it('refuses frames outside verification routes and blocks top-level escape before connecting',async()=>{
    await open('outside','/outside');await expect(engine.verificationFrame('outside').then(()=> 'returned a frame')).rejects.toMatchObject({status:403});
    await open('escape');const frame=await engine.verificationFrame('escape');const before=outsideHits;
    await expect(inputOutcome('escape',{frameId:frame.id,action:{kind:'click',x:40,y:200}})).rejects.toThrow();
    expect(outsideHits).toBe(before);
    await expect(inputOutcome('escape',{frameId:frame.id,action:{kind:'click',x:40,y:30}})).rejects.toMatchObject({status:409});
  });

  it('retains the verification navigation boundary during an ordinary completion read',async()=>{
    await open('read-guard');await engine.verificationFrame('read-guard');const snapshot=await engine.read('read-guard');const before=outsideHits;
    const page=(engine as unknown as {pages:Map<string,{page:Page}>}).pages.get('read-guard')!.page;
    const blocked=page.waitForEvent('requestfailed',{predicate:request=>request.isNavigationRequest()&&request.url()===`${origin}/outside`,timeout:3000});
    void blocked.catch(()=>{});
    // Chromium may keep the original document or replace it with an error page
    // after route.abort. Assert the blocked navigation itself, not that snapshot
    // collection happens to reject in one of those browser outcomes.
    await engine.act('read-guard',{snapshotId:snapshot.id,fields:{},clickId:snapshot.elements.find(e=>e.label==='Outside')!.id}).catch(()=>{});
    await blocked;
    expect(outsideHits).toBe(before);
  });

  it.each([1,2,3,4,5])('settles a blocked human navigation before a deliberate task navigation %s',async()=>{
    await open('escape-resume');const frame=await engine.verificationFrame('escape-resume');const before=outsideHits;
    await expect(inputOutcome('escape-resume',{frameId:frame.id,action:{kind:'click',x:40,y:200}})).rejects.toThrow();
    expect(outsideHits).toBe(before);
    await engine.navigate('escape-resume',`${origin}/outside`);expect(outsideHits).toBe(before+1);
  });

  it('restricts a newly observed challenge before its first human frame request',async()=>{
    const snapshot=await open('initial-guard');const before=outsideHits;
    const page=(engine as unknown as {pages:Map<string,{page:Page}>}).pages.get('initial-guard')!.page;
    const blocked=page.waitForEvent('requestfailed',{predicate:request=>request.isNavigationRequest()&&request.url()===`${origin}/outside`,timeout:3000});
    void blocked.catch(()=>{});
    // The aborted navigation may leave a readable Chromium error page.
    // Observe the boundary itself before the first verificationFrame request.
    await engine.act('initial-guard',{snapshotId:snapshot.id,fields:{},clickId:snapshot.elements.find(e=>e.label==='Outside')!.id}).catch(()=>{});
    await blocked;
    expect(outsideHits).toBe(before);
  });

  it('uses the ordinary job lock and stops an in-flight action without reopening the page',async()=>{
    await open('close');const frame=await engine.verificationFrame('close');
    const started=new Promise<void>(r=>{navigationStarted=r;});
    const pending=engine.verificationInput('close',{frameId:frame.id,action:{kind:'click',x:40,y:260}}).then(()=> 'fulfilled',error=>({status:error.status,message:error.message}));
    await started;
    await expect(engine.read('close')).rejects.toMatchObject({status:409});
    await expect(engine.verificationFrame('close')).rejects.toMatchObject({status:409});
    await engine.closePage('close');
    expect(await pending).toMatchObject({status:410});
    await expect(engine.verificationFrame('close')).rejects.toMatchObject({status:410});
    await expect(inputOutcome('close',{frameId:frame.id,action:{kind:'text',text:'never-typed'}})).rejects.toMatchObject({status:410});
  },10000);

  it('invalidates pending verification work when the entire browser engine closes',async()=>{
    await open('shutdown');const frame=await engine.verificationFrame('shutdown');
    const started=new Promise<void>(r=>{navigationStarted=r;});
    const pending=inputOutcome('shutdown',{frameId:frame.id,action:{kind:'click',x:40,y:260}}).catch(error=>({status:error.status}));
    await started;await engine.close();expect(await pending).toMatchObject({status:410});
    await expect(engine.verificationFrame('shutdown').then(()=> 'returned a frame')).rejects.toMatchObject({status:410});
    await expect(inputOutcome('shutdown',{frameId:frame.id,action:{kind:'click',x:40,y:30}})).rejects.toMatchObject({status:410});
  },10000);
});
