import {expect,test} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {minimalPdf} from './helpers/minimal-pdf';
test.each(['chromium','webkit'] as const)('reads, selects text, scrolls and zooms an ordinary PDF locally in %s',async engine=>{
 const vite=await createServer({logLevel:'silent',server:{host:'127.0.0.1',port:0}});await vite.listen();const browser=await(engine==='webkit'?webkit.launch():chromium.launch());
 try{const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});await page.addInitScript(bytes=>{(window as any).__pdfBytes=bytes;},[...minimalPdf(['First PDF page','Second PDF page'])]);
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/standalone-pdf.html`);
  await expect.poll(()=>page.locator('.pdfViewer .page canvas').count(),{timeout:15000}).toBeGreaterThan(0);
  await page.locator('[data-pdf-ready=true]').waitFor();expect(await page.locator('.pdfViewer .page canvas').first().evaluate((canvas:HTMLCanvasElement)=>{const values=canvas.getContext('2d')!.getImageData(0,0,canvas.width,Math.min(canvas.height,200)).data;for(let index=0;index<values.length;index+=4)if(values[index]<128&&values[index+1]<128&&values[index+2]<128&&values[index+3]>0)return true;return false;})).toBe(true);
  await expect.poll(()=>page.locator('.textLayer').allTextContents(),{timeout:10000}).toContain('First PDF page');expect(await page.locator('[role=alert]').allTextContents()).toEqual([]);
  const viewer=page.locator('[data-pdf-scroll]'),before=await page.locator('.pdfViewer .page').first().boundingBox();await page.getByRole('button',{name:'放大 PDF'}).click();await expect.poll(async()=>(await page.locator('.pdfViewer .page').first().boundingBox())!.width).toBeGreaterThan(before!.width*1.3);
  await viewer.evaluate(n=>n.scrollTo(0,n.scrollHeight));await expect.poll(()=>viewer.evaluate(n=>n.scrollTop)).toBeGreaterThan(0);await expect.poll(()=>page.locator('.textLayer').allTextContents()).toContain('Second PDF page');
 }finally{await browser.close();await vite.close();}
},30000);
