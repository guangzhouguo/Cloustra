import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import sharp from 'sharp';

it('keeps painted pixels until the next frame is decoded and retains them on failed input',async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
  const port=(server.httpServer!.address() as {port:number}).port;
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const jpeg=async(background:string)=>'data:image/jpeg;base64,'+(await sharp({create:{width:480,height:800,channels:3,background}}).jpeg().toBuffer()).toString('base64');
    const first={id:'first',verificationId:'render-verification',width:480,height:800,image:await jpeg('#ff0000')};
    const second={...first,id:'second',image:await jpeg('#0000ff')};
    let next=first,reads=0;const page=await browser.newPage({viewport:{width:390,height:844}});
    await page.route('**/api/browser/**',route=>{
      if(route.request().method()==='POST')return route.fulfill({status:502,contentType:'application/json',body:JSON.stringify({error:'synthetic input timeout'})});
      reads++;return route.fulfill({contentType:'application/json',body:JSON.stringify(next)});
    });
    await page.goto(`http://127.0.0.1:${port}/tests/fixtures/verification-render.html`);
    const screen=page.locator('.browser-verification-screen');
    await expect.poll(()=>screen.isEnabled()).toBe(true);
    const pixel=async()=>Array.from(await sharp(await screen.screenshot()).extract({left:20,top:20,width:1,height:1}).removeAlpha().raw().toBuffer());
    expect((await pixel())[0]).toBeGreaterThan(220);
    await page.evaluate(()=>{
      const original=HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode=function(){return new Promise<void>((resolve,reject)=>{
        (window as any).releaseDecode=()=>original.call(this).then(resolve,reject);
      });};
    });
    const before=reads;next=second;
    await expect.poll(()=>reads).toBeGreaterThan(before);
    // Slow decoding must not erase/repaint the old picture or accept clicks on it.
    expect((await pixel())[0]).toBeGreaterThan(220);
    expect(await screen.isEnabled()).toBe(false);
    await page.evaluate(()=>{(window as any).releaseDecode();});
    await expect.poll(()=>screen.isEnabled()).toBe(true);
    expect((await pixel())[2]).toBeGreaterThan(220);
    await screen.click({position:{x:20,y:20}});
    await page.getByRole('alert').waitFor();
    expect(await screen.isVisible()).toBe(true);expect(await screen.isEnabled()).toBe(false);
    expect((await pixel())[2]).toBeGreaterThan(220);
  }finally{await browser.close();await server.close();}
},20000);
