import {expect,it} from 'vitest';import {chromium,webkit} from 'playwright-core';import {createServer} from 'vite';import {existsSync} from 'node:fs';import sharp from 'sharp';
for(const engine of [chromium,webkit])it.skipIf(engine===webkit&&!existsSync(webkit.executablePath()))(engine.name()+': paints background resources and gradients, releases removed references and ignores unsafe CSS',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await engine.launch(engine===chromium?{channel:'chrome'}:{});let external=0;
 try{const page=await browser.newPage();page.on('request',r=>{if(r.url().includes('attacker.invalid'))external++;});await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-background-surface.html');await page.waitForFunction(()=>(window as any).ready);
  const node:any={id:2,tag:'div',attrs:{id:'background'},style:{width:'40px',height:'40px','background-color':'white','background-size':'40px 40px'},backgroundImages:[{css:'linear-gradient(to right, transparent 50%, rgb(0, 0, 255) 50%)'},{resourceId:'texture'}]};
  await page.evaluate(node=>(window as any).surface.snapshot({documentId:'bg',revision:0,nodes:[{id:1,tag:'body',children:[node]}]}),node);
  await expect.poll(()=>page.evaluate(()=>(window as any).requested.includes('texture'))).toBe(true);
  const green=await sharp({create:{width:40,height:40,channels:3,background:'#00cc44'}}).png().toBuffer();await page.evaluate(bytes=>(window as any).surface.resource('texture','image/png',new Uint8Array(bytes)),Array.from(green));
  const bg=page.frameLocator('iframe').locator('#background');const colors=async()=>{const {data,info}=await sharp(await bg.screenshot()).ensureAlpha().raw().toBuffer({resolveWithObject:true});return [10,30].map(x=>Array.from(data.subarray((20*info.width+x)*4,(20*info.width+x)*4+4)));};
  await expect.poll(async()=>{const p=await colors();return p[0][1]>180&&p[0][0]<20&&p[1][2]>230&&p[1][0]<20;}).toBe(true);
  const old=await bg.evaluate(el=>getComputedStyle(el).backgroundImage.match(/blob:[^\"]+/)?.[0]);expect(old).toBeTruthy();
  await page.evaluate(node=>{(window as any).surface.patch({documentId:'bg',revision:1,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'state',id:2,node:{...node,backgroundImages:[{css:'url(https://attacker.invalid/x)'},{css:'linear-gradient(red,blue),url(https://attacker.invalid/x)'},{resourceId:'bad"url'}]}}]});},node);
  await expect.poll(()=>bg.evaluate(el=>getComputedStyle(el).backgroundImage)).toBe('none');expect(await bg.evaluate((_el,src)=>new Promise(resolve=>{const image=new Image();image.onload=()=>resolve(true);image.onerror=()=>resolve(false);image.src=src!;}),old)).toBe(false);expect(external).toBe(0);
  await page.evaluate(bytes=>(window as any).surface.resource('texture','image/png',new Uint8Array(bytes)),Array.from(green));expect(await bg.evaluate(el=>getComputedStyle(el).backgroundImage)).toBe('none');expect(await page.evaluate(()=>(window as any).resync)).toEqual([]);
 }finally{await browser.close();await vite.close();}
},20000);
