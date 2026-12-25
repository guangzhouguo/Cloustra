import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import sharp from 'sharp';

it.each(['chrome','webkit'])('renews an expired history photo only once and actually retries the original on %s',async engine=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 const browser=engine==='chrome'?await chromium.launch({channel:'chrome',headless:true}):await webkit.launch();
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}}),threadId='01999999-1111-7111-8111-111111111111';
  const source=sharp({create:{width:900,height:600,channels:3,background:'seagreen'}});
  const [thumb,full]=await Promise.all([source.clone().resize(200).webp().toBuffer(),source.png().toBuffer()]);
  const refreshed='/api/session-images/'+(engine==='webkit'?'fixture':'new');
  let renewals=0,originals=0,ready=false;
  const resolves:string[]=[];
  await page.route('**/api/**',route=>{
   const req=route.request(),u=new URL(req.url()),path=u.pathname;
   if(path.endsWith('/documents/resolve')){
    const {url}=req.postDataJSON();resolves.push(url);
    return renewals&&url===refreshed?route.fulfill({json:{document:null}}):route.fulfill({status:404,json:{error:'链接过期'}});
   }
   if(path==='/api/apps/codex/sessions/'+threadId+'/history'){
    if(u.searchParams.get('turnId')!=='turn'||u.searchParams.get('itemId')!=='prior'||u.searchParams.get('imageId')!=='a'.repeat(32))return route.fulfill({status:400});
    renewals++;
    return route.fulfill({json:{threadId,image:{id:'a'.repeat(32),name:'图片 2.png',url:refreshed,thumbnail:true}}});
   }
   if(u.searchParams.has('quality'))return route.fulfill({contentType:'image/webp',body:thumb});
   if(!renewals||path!==refreshed)return route.fulfill({status:404,json:{error:'原图暂不可用'}});
   originals++;
   return ready?route.fulfill({contentType:'image/png',body:full}):route.fulfill({status:503,json:{error:'读取失败'}});
  });
  await page.goto('http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port+'/tests/fixtures/image-preview.html?history');
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>('.synced-image-thumbnail img')?.naturalWidth===200);
  await page.getByRole('button',{name:'放大查看 图片 2.png'}).click();
  const dialog=page.getByRole('dialog');
  await expect.poll(()=>originals,{timeout:4000}).toBe(1);
  await dialog.getByRole('button',{name:'重试打开'}).waitFor({timeout:3500});
  expect(await dialog.locator('img').evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBe(200);
  expect(await dialog.locator('img').isVisible()).toBe(true);
  expect(resolves.at(-1)).toBe(refreshed);
  expect(renewals).toBe(1);
  ready=true;
  await dialog.getByRole('button',{name:'重试打开'}).click();
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>('dialog img')?.naturalWidth===900,null,{timeout:3500});
  await dialog.getByRole('button',{name:'加入 Magic Space'}).waitFor({timeout:3500});
  await dialog.getByRole('button',{name:'关闭图片预览'}).click();
  await dialog.waitFor({state:'detached'});
  await page.getByRole('button',{name:'放大查看 图片 2.png'}).click();
  await dialog.getByRole('button',{name:'加入 Magic Space'}).waitFor({timeout:3500});
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>('dialog img')?.naturalWidth===900,null,{timeout:3500});
  expect([renewals,originals]).toEqual([1,2]);
 }finally{await browser.close();await server.close();}
},20000);

it.each(['message','draft'])('zooms and pans a %s photo inside its own viewport without zooming the phone page',async mode=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(4000);page.setDefaultNavigationTimeout(15000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  const bytes=await sharp({create:{width:1200,height:1800,channels:3,background:'#397466'}}).png().toBuffer();
  await page.route('**/api/session-images/fixture',route=>route.fulfill({contentType:'image/png',body:bytes}));
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/image-preview.html?${mode}`);
  if(mode==='message')await page.getByRole('button',{name:'放大查看 portrait.png',exact:true}).click();
  const dialog=page.getByRole('dialog'),image=dialog.getByRole('img',{name:'portrait.png',exact:true});
  await expect.poll(()=>image.evaluate((element:HTMLImageElement)=>element.naturalWidth)).toBe(1200);
  const initial=(await image.boundingBox())!;
  await dialog.getByRole('button',{name:'缩小图片',exact:true}).click();
  await expect.poll(async()=>(await image.boundingBox())!.width).toBeLessThan(initial.width*.9);
  await dialog.getByRole('button',{name:'适应窗口',exact:true}).click();
  for(let i=0;i<4;i++)await dialog.getByRole('button',{name:'放大图片',exact:true}).click();
  await expect.poll(async()=>(await image.boundingBox())!.width).toBeGreaterThan(initial.width*1.9);
  const viewport=dialog.getByRole('region',{name:'图片移动区域',exact:true}),bounds=(await viewport.boundingBox())!;
  const session=await page.context().newCDPSession(page);
  const contact=(id:number,x:number,y:number)=>({id,x,y});
  const touch=async(type:'touchStart'|'touchMove'|'touchEnd',touchPoints:Array<{id:number;x:number;y:number}>)=>session.send('Input.dispatchTouchEvent',{type,touchPoints});
  const x=bounds.x+bounds.width*.55,y=bounds.y+bounds.height*.6;
  const before=await viewport.evaluate(element=>({x:element.scrollLeft,y:element.scrollTop}));
  await touch('touchStart',[contact(1,x,y)]);await touch('touchMove',[contact(1,x-60,y-100)]);await touch('touchEnd',[]);
  await expect.poll(()=>viewport.evaluate(element=>element.scrollTop)).toBeGreaterThan(before.y+60);
  await expect.poll(()=>viewport.evaluate(element=>element.scrollLeft)).toBeGreaterThan(before.x+30);
  const top=await viewport.evaluate(element=>element.scrollTop);
  await touch('touchStart',[contact(2,x-30,y-100)]);await touch('touchMove',[contact(2,x+10,y+20)]);await touch('touchEnd',[]);
  await expect.poll(()=>viewport.evaluate(element=>element.scrollTop)).toBeLessThan(top-60);
  await dialog.getByRole('button',{name:'适应窗口',exact:true}).click();
  await touch('touchStart',[contact(3,x-50,y),contact(4,x+50,y)]);
  await touch('touchMove',[contact(3,x-100,y),contact(4,x+100,y)]);
  await expect.poll(async()=>(await image.boundingBox())!.width).toBeGreaterThan(initial.width*1.9);
  await touch('touchEnd',[contact(4,x+100,y)]);
  const afterPinch=await viewport.evaluate(element=>element.scrollTop);
  await touch('touchMove',[contact(3,x-100,y+60)]);await touch('touchEnd',[]);
  await expect.poll(()=>viewport.evaluate(element=>element.scrollTop)).toBeLessThan(afterPinch-30);
  await touch('touchStart',[contact(5,x-100,y),contact(6,x+100,y)]);
  await touch('touchMove',[contact(5,x-30,y),contact(6,x+30,y)]);await touch('touchEnd',[]);
  await expect.poll(async()=>(await image.boundingBox())!.width).toBeLessThan(initial.width*.7);
  expect(await page.evaluate(()=>({scale:visualViewport?.scale,y:scrollY,overflow:document.documentElement.scrollWidth>innerWidth}))).toEqual({scale:1,y:0,overflow:false});
  await dialog.getByRole('button',{name:'适应窗口',exact:true}).click();
  await expect.poll(()=>viewport.evaluate(element=>({x:element.scrollLeft,y:element.scrollTop}))).toEqual({x:0,y:0});
  for(const width of [320,768]){
   await page.setViewportSize({width,height:844});
   await expect.poll(async()=>{const photo=(await image.boundingBox())!,area=(await viewport.boundingBox())!;return photo.width<=area.width+.5&&photo.height<=area.height+.5;}).toBe(true);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
  }
  expect(errors).toEqual([]);
 }finally{await browser.close();await server.close();}
},30000);

it.each(['message','draft'])('recovers a %s photo after a temporary loading failure without reopening the dialog',async mode=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(4000);page.setDefaultNavigationTimeout(15000);
  const bytes=await sharp({create:{width:1200,height:1800,channels:3,background:'#397466'}}).png().toBuffer();let failure=true;
  await page.route('**/api/session-images/fixture',route=>failure?route.fulfill({status:503,contentType:'application/json',body:'{"error":"Temporary image failure"}'}):route.fulfill({contentType:'image/png',body:bytes}));
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/image-preview.html?${mode}`);
  if(mode==='message')await page.getByRole('button',{name:'放大查看 portrait.png',exact:true}).click();
  const dialog=page.getByRole('dialog');await dialog.getByText('图片暂不可用',{exact:false}).waitFor();
  failure=false;await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect.poll(()=>dialog.getByRole('img',{name:'portrait.png',exact:true}).evaluate((image:HTMLImageElement)=>image.naturalWidth)).toBe(1200);
  expect(await dialog.getByText('图片暂不可用',{exact:false}).count()).toBe(0);
 }finally{await browser.close();await server.close();}
},15000);

it('requests only a small thumbnail until the user opens the full image',async({onTestFinished})=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});
 onTestFinished(()=>server.close());
 await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 onTestFinished(()=>browser.close());
 const page=await browser.newPage(),reads:string[]=[];
 const source=sharp({create:{width:1000,height:800,channels:3,background:'seagreen'}});
 const full=await source.clone().png().toBuffer(),thumb=await source.resize(400).webp().toBuffer();
 await page.route('**/api/session-images/fixture*',route=>{
  const variant=new URL(route.request().url()).searchParams.get('quality')??'original';
  reads.push(variant);return route.fulfill({contentType:variant==='thumbnail'?'image/webp':'image/png',body:variant==='thumbnail'?thumb:full});
 });
 await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/image-preview.html?thumbnail`);
 await page.waitForFunction(()=>document.querySelector<HTMLImageElement>('.synced-image-thumbnail img')?.naturalWidth===400);
 expect(reads).toEqual(['thumbnail']);
 await page.getByRole('button',{name:'放大查看 portrait.png',exact:true}).click();
 await page.waitForFunction(()=>document.querySelector<HTMLImageElement>('dialog img')?.naturalWidth===1000);
 expect(reads).toEqual(['thumbnail','original']);
});

it('recovers a failed full image on workspace return without a browser online event',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage(),source=sharp({create:{width:900,height:600,channels:3,background:'seagreen'}});
  const thumb=await source.clone().resize(200).webp().toBuffer(),full=await source.png().toBuffer();let attempts=0;
  await page.route('**/api/session-images/fixture*',route=>{
   if(new URL(route.request().url()).searchParams.has('quality'))return route.fulfill({contentType:'image/webp',body:thumb});
   if(++attempts===1)return route.fulfill({status:503,json:{error:'会话连接暂不可用'}});
   return route.fulfill({contentType:'image/png',body:full});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/image-preview.html?thumbnail`);
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>('.synced-image-thumbnail img')?.naturalWidth===200);
  await page.getByRole('button',{name:'放大查看 portrait.png'}).click();
  await page.getByRole('dialog').getByText('原图暂不可用，已显示缩略图').waitFor({timeout:4000});
  await page.evaluate(async()=>{
   const visibility=await(new Function('return import("/src/client/app-surface-visibility.ts")'))();
   visibility.setAppSurfaceActive(false);visibility.setAppSurfaceActive(true);
  });
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>('dialog img')?.naturalWidth===900,null,{timeout:3000});
  expect(attempts).toBe(2);
 }finally{await browser.close();await server.close();}
},15000);
