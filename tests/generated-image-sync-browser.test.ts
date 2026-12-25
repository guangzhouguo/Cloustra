import {expect,it} from 'vitest';
import {createServer} from 'vite';
import sharp from 'sharp';
import {chromium,webkit} from 'playwright-core';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

it.each(['chromium','webkit'] as const)('shows generated artwork outside a closed process record and opens the authenticated original in %s',async engine=>{
 const sample=(width:number,height:number)=>sharp({create:{width,height,channels:3,background:'#2563eb'}}).png().toBuffer();
 const images=new Map([
  ['/api/session-images/generated-fixture',await sample(1024,1024)],
  ['/api/session-images/generated-second',await sample(960,480)],
  ['/api/session-images/portrait',await sample(480,960)]
 ]);
 let authenticated=0;
 const cacheDir=await mkdtemp(join(tmpdir(),'generated-image-ui-')),vite=await createServer({cacheDir,plugins:[{name:'generated-media-fixture',configureServer(server){server.middlewares.use((request,response,next)=>{
  const bytes=images.get(request.url??'');if(!bytes)return next();
  if(!request.headers.cookie?.includes('fixture-session=paired')){response.statusCode=403;response.end('Session required');return;}
  authenticated++;response.setHeader('Content-Type','image/png');response.end(bytes);
 });}}],server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
 const browser=engine==='chromium'?await chromium.launch({channel:'chrome',headless:true}):await webkit.launch();
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);
  const origin=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}`;
  await page.context().addCookies([{name:'fixture-session',value:'paired',url:origin,sameSite:'Lax'}]);
  const previewFrames=async()=>page.locator('.message.assistant .synced-image-thumbnail').evaluateAll(buttons=>buttons.map(button=>{
   const image=button.querySelector('img')!,frame=button.getBoundingClientRect(),rect=image.getBoundingClientRect();
   return {width:frame.width,height:frame.height,background:getComputedStyle(button).backgroundColor,
    fits:frame.width===rect.width&&frame.height===rect.height&&frame.x===rect.x&&frame.y===rect.y};
  }));
  await page.goto(origin+'/tests/fixtures/generated-image-conversation.html?body');
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.message.assistant .synced-image-thumbnail img')).filter(img=>(img as HTMLImageElement).naturalWidth>0).length===2);
  for(const width of [1200,320]){
   await page.setViewportSize({width,height:844});
   const frames=await previewFrames();
   expect(frames.map(frame=>frame.width/frame.height)).toEqual([1,0.5]);
   for(const frame of frames){
    expect(frame.height).toBeGreaterThan(0);
    expect(frame.height).toBeLessThanOrEqual(170);
    expect(frame.fits).toBe(true);
    expect(frame.background).toBe('rgba(0, 0, 0, 0)');
   }
  }
  await page.goto(origin+'/tests/fixtures/generated-image-conversation.html');
  const thumbnail=page.getByRole('button',{name:'放大查看 generated.png',exact:true});await thumbnail.waitFor();
  expect(await page.locator('.conversation-process .conversation-generated-images').count()).toBe(1);
  await page.getByRole('button',{name:'完成生成'}).click();
  await page.locator('.message.assistant .conversation-generated-images').waitFor();
  expect(await page.locator('.conversation-process .conversation-generated-images').count()).toBe(0);
  expect(await thumbnail.count()).toBe(1);expect(await thumbnail.locator('xpath=ancestor::details').count()).toBe(0);
  expect(await page.locator('.conversation-activity').first().getAttribute('open')).toBeNull();
  await expect.poll(()=>thumbnail.locator('img').evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBe(1024);
  for (const width of [1200, 760, 390]) {
   await page.setViewportSize({width, height:844});
   await expect.poll(()=>thumbnail.locator('img').evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBe(1024);
   const left = (selector:string) => page.locator(selector).first().evaluate(el=>el.getBoundingClientRect().left);
   const bodyLeft = await left('.message.assistant .message-text');
   const reply=await page.locator('.message.assistant .message-text').first().boundingBox();
   expect((await thumbnail.boundingBox())!.y).toBeGreaterThanOrEqual(reply!.y+reply!.height);
   const choices=page.locator('.generated-image-choices button');
   expect(await choices.count()).toBe(2);
   expect(await choices.first().evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
   const strip=await choices.first().boundingBox(),main=await thumbnail.boundingBox();
   expect(main!.height).toBeLessThanOrEqual(width<=600?180:216);
   expect(main!.width).toBeCloseTo(main!.height,0);
   expect(strip!.x+strip!.width).toBeLessThanOrEqual(width);
   if(width<=600) expect(strip!.y).toBeGreaterThanOrEqual(main!.y+main!.height-1);
   else expect(strip!.x).toBeGreaterThanOrEqual(main!.x+main!.width-1);
   await choices.nth(1).click();
   expect(await choices.nth(1).getAttribute('aria-pressed')).toBe('true');
   const other=page.getByRole('button',{name:'放大查看 second.png',exact:true});
   await expect.poll(()=>other.locator('img').evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBe(960);
   expect(await previewFrames()).toMatchObject([{fits:true,background:'rgba(0, 0, 0, 0)'}]);
   const landscape=await other.boundingBox();
   expect(landscape!.width).toBeLessThanOrEqual(320);
   expect(landscape!.width/landscape!.height).toBeCloseTo(2,1);
   await choices.first().click();
   await thumbnail.waitFor();
   expect(await choices.first().getAttribute('aria-pressed')).toBe('true');
   for (const selector of ['.synced-image-thumbnail', '.conversation-progress-live .message-text', '.conversation-activity>summary', '.native-activity-status .send-progress']) {
    expect(await left(selector), `${engine}, ${width}px, ${selector}`).toBeCloseTo(bodyLeft, 0);
   }
  }
  await thumbnail.click();const dialog=page.getByRole('dialog');await dialog.waitFor();
  await expect.poll(()=>dialog.getByRole('img',{name:'generated.png',exact:true}).evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBe(1024);
  expect((await dialog.boundingBox())!.height).toBeGreaterThan(360);
  expect(authenticated).toBeGreaterThan(0);
  await page.goto(origin+'/tests/fixtures/generated-image-conversation.html?single');
  await page.getByRole('button',{name:'完成生成'}).click();
  await expect.poll(()=>thumbnail.locator('img').evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBe(1024);
  expect(await page.locator('.generated-image-choices').count()).toBe(0);
  for(const width of [1200,390]){
   await page.setViewportSize({width,height:844});
   expect(await previewFrames()).toMatchObject([{fits:true,background:'rgba(0, 0, 0, 0)'}]);
   const preview=await thumbnail.boundingBox();
   expect(preview!.height).toBeGreaterThan(120);
   expect(preview!.height).toBeLessThanOrEqual(width<=600?180:216);
   expect(preview!.width).toBeCloseTo(preview!.height,0);
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
 }finally{await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);
