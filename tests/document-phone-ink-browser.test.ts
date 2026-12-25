import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {createServer as httpServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import express from 'express';
import {chromium} from 'playwright-core';
import {UwDocuments} from '../src/server/uw/documents';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';

const thread='11111111-1111-4111-8111-111111111111';
it('draws an open arc by finger on a phone, saves the linked PDF comment, and remembers opting out',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phone-ink-')),python=resolve('.local/pdf-editor-venv/bin/python'),source=join(root,'source.pdf');
  execFileSync(python,['-c','import pymupdf,sys\nd=pymupdf.open();d.new_page(width=600,height=800);d.save(sys.argv[1])',source]);
  const documents=new UwDocuments({directory:join(root,'docs'),python}),doc=await documents.open(thread,source);
  const app=express();app.use(express.json({limit:'512kb'}));
  app.use((req,res,next)=>{if(req.method==='POST'&&req.header('X-Butler-Token')!=='isolated-ink-fixture')return res.sendStatus(403);next();});
  app.use('/api/uw',uwDocumentRoutes({documents}));
  const api=httpServer(app);await new Promise<void>(resolve=>api.listen(0,'127.0.0.1',resolve));
  const vite=await createServer({server:{host:'127.0.0.1',port:0,proxy:{'/api':`http://127.0.0.1:${(api.address() as {port:number}).port}`}},logLevel:'silent'});await vite.listen();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    // The same tablet stays on the desktop document layout even with the keyboard open.
    const tablet=await browser.newPage({viewport:{width:768,height:1024},screen:{width:768,height:1024},hasTouch:true,isMobile:true});
    await tablet.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/notability-ink.html?document='+doc.id);
    await tablet.getByRole('button',{name:'打开笔记'}).click();
    await tablet.getByRole('button',{name:'自由画笔',exact:true}).click();
    await tablet.getByRole('button',{name:'手写设置'}).click();
    const tabletCdp=await tablet.context().newCDPSession(tablet);
    for(const viewport of [{width:768,height:1024},{width:1024,height:768},{width:768,height:490}]){
      // A keyboard resizes the viewport but cannot change the physical screen.
      const landscape=viewport.width===1024;
      await tabletCdp.send('Emulation.setDeviceMetricsOverride',{...viewport,deviceScaleFactor:1,mobile:true,screenWidth:landscape?1024:768,screenHeight:landscape?768:1024});
      expect(await tablet.getByRole('checkbox',{name:'手指书写'}).isChecked()).toBe(false);
      expect(await tablet.locator('.uw-document-body').evaluate(el=>getComputedStyle(el).flexDirection),JSON.stringify(viewport)).toBe('row');
    }
    await tablet.close();
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,deviceScaleFactor:2});
    page.setDefaultTimeout(6000);
    const cdp=await page.context().newCDPSession(page),canvas=page.locator('.uw-document-page');
    const button=(name:string)=>page.getByRole('button',{name,exact:true});
    const open=async()=>{
      await button('打开笔记').click();
      await page.waitForFunction(()=>!!document.querySelector<HTMLImageElement>('.uw-document-page>img')?.naturalWidth);
      await button('自由画笔').click();
    };
    await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/notability-ink.html?document=${doc.id}`);
    await open();
    const input=page.getByRole('checkbox',{name:'手指书写'});
    await button('手写设置').click();
    expect(await input.isChecked()).toBe(true);
    await button('收起设置').click();
    const arc=async(interrupt=false)=>{
      const box=(await canvas.boundingBox())!;
      const touch=(type:'touchStart'|'touchMove',x:number,y:number)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:[{x:box.x+x*box.width,y:box.y+y*box.height,radiusX:22,radiusY:21}]});
      if(interrupt)await canvas.evaluate(el=>el.addEventListener('pointerdown',ev=>el.setAttribute('data-pointer',String((ev as PointerEvent).pointerId)),{once:true}));
      await touch('touchStart',.65,.12);
      await touch('touchMove',.42,.1);await touch('touchMove',.28,.17);await touch('touchMove',.28,.26);
      if(interrupt)await canvas.evaluate(el=>el.releasePointerCapture(Number(el.getAttribute('data-pointer'))));
      await touch('touchMove',.52,.32);
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    };
    const box=(await canvas.boundingBox())!;
    await page.touchscreen.tap(box.x+60,box.y+70);
    expect(await canvas.locator('.uw-document-ink').count()).toBe(0);
    // Real cancellation and the start of a pinch must still discard the gesture.
    for(const pinch of [false,true]){
      const first={id:1,x:box.x+60,y:box.y+70},moved={...first,x:first.x+50};
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[first]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[moved]});
      if(pinch)await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[moved,{id:2,x:first.x+100,y:first.y+50}]});
      await cdp.send('Input.dispatchTouchEvent',{type:pinch?'touchEnd':'touchCancel',touchPoints:[]});
      expect(await canvas.locator('.uw-document-ink').count()).toBe(0);
    }
    await arc(true);
    await button('添加批注 (1)').waitFor();
    await button('撤销').click();
    expect(await canvas.locator('.uw-document-ink').count()).toBe(0);
    await arc();
    await button('添加批注 (1)').click();
    await page.getByLabel('批注意见').fill('请核对这里');
    await button('完成批注').click();
    await button('保存并更新主机上的原文件').click();
    await expect.poll(async()=>(await documents.get(thread,doc.id)).revision,{timeout:7000}).toBe(1);
    const saved=await documents.get(thread,doc.id),stroke=saved.ink!.objects[0];
    expect(saved.ink!.objects).toHaveLength(1);
    expect(stroke.type).toBe('ink');
    expect(stroke.points!.at(-1)!.y-stroke.points![0].y).toBeGreaterThan(.1);
    expect(saved.comments).toEqual([expect.objectContaining({markIds:[stroke.id],text:'请核对这里'})]);
    expect(saved.marks![0].rect.width).toBeGreaterThan(.25);
    await button('手写设置').click();await input.uncheck();
    await page.reload();await open();
    await button('手写设置').click();
    expect(await input.isChecked()).toBe(false);
    await button('收起设置').click();
    await arc();
    expect(await canvas.locator('.uw-document-ink').count()).toBe(1);
  }finally{
    await browser.close();await vite.close();api.closeAllConnections();await new Promise<void>(done=>api.close(()=>done()));
    await rm(root,{recursive:true,force:true});
  }
},50000);
