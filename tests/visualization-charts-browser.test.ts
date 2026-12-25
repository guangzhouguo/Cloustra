import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {createServer} from 'vite';
import {expect,it} from 'vitest';
import {visualizationAssetHeaders} from '../src/server/visualization-assets';

const runner='/tools/visualization/1/index.html';
const chart='https://persistent.oaistatic.com/plugins/visualize/charts/1.13.7/plot.js';
// Simulate a pinned module without downloading a third-party library in CI.
const moduleBody=`export function mount(host, options) {
  function update({value}) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('aria-label',value);
    host.replaceChildren(svg);
  }
  update(options);
  return {update};
}`;
const mapping={imports:{'visualize:plot':chart},integrity:{[chart]:'sha256-'+createHash('sha256').update(moduleBody).digest('base64')}};
const diagram=`<label>频窗上限<select><option>750</option><option>800</option></select></label>
<div data-visualize-await-ready></div><div data-visualize-await-ready></div>
<script type="importmap">${JSON.stringify(mapping)}</script>
<script type="module">
import * as Plot from "visualize:plot";
const picker=document.querySelector('select');
const views=Array.from(document.querySelectorAll('[data-visualize-await-ready]'),host=>Plot.mount(host,{value:picker.value}));
picker.onchange=()=>views.forEach(view=>view.update({value:picker.value}));
</script>`;
it('keeps chart failures visible, retries and updates both charts inside the isolated session preview',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});
 await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:320,height:660}});
  page.setDefaultTimeout(5000);
  let attempts=0;
  await page.route(chart,route=>++attempts===1?route.abort():route.fulfill({contentType:'text/javascript',headers:{'Access-Control-Allow-Origin':'*'},body:moduleBody}));
  await page.route('**'+runner,route=>route.fulfill({contentType:'text/html',headers:visualizationAssetHeaders(runner)!,body:readFileSync('public'+runner)}));
  await page.route('**/api/**',route=>{
   const url=route.request().url();
   if(url.endsWith('/documents/preview'))return route.fulfill({json:{threadId:'11111111-1111-4111-8111-111111111111',id:'22222222-2222-4222-8222-222222222222',name:'design.html'}});
   if(url.endsWith('/original/download'))return route.fulfill({contentType:'application/octet-stream',headers:{'Content-Length':String(Buffer.byteLength(diagram))},body:diagram});
   return route.abort();
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/message-visualization.html`);
  await page.getByRole('button',{name:'查看交互草图'}).click();
  const frame=page.frameLocator('iframe');
  await frame.locator('select').waitFor();
  expect(await page.getByRole('alert').innerText()).toContain('草图未能完整显示');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.setViewportSize({width:960,height:800});
  await page.evaluate("import('/src/client/language.ts').then(lang=>lang.applyViewLanguage('en'))");
  expect(await page.getByRole('alert').innerText()).toContain('The sketch could not be displayed in full');
  await page.getByRole('button',{name:'Retry',exact:true}).click();
  await expect.poll(()=>frame.locator('svg[aria-label="750"]').count()).toBe(2);
  expect(await page.getByRole('alert').count()).toBe(0);
  await frame.locator('select').selectOption('800');
  await expect.poll(()=>frame.locator('svg[aria-label="800"]').count()).toBe(2);
  expect(attempts).toBe(2);
  // A second load on the same element must not redeliver the original file.
  await frame.locator('body').evaluate(()=>window.addEventListener('message',event=>{
   if(event.data?.type==='butler-visualization-init')document.body.dataset.repeated='true';
   if(event.data==='end-check')document.body.dataset.checked='true';
  }));
  await page.locator('iframe').evaluate(element=>{
   element.dispatchEvent(new Event('load'));
   (element as HTMLIFrameElement).contentWindow!.postMessage('end-check','*');
  });
  await frame.locator('body[data-checked]').waitFor();
  expect(await frame.locator('body').getAttribute('data-repeated')).toBeNull();
 }finally{await browser.close();await server.close();}
},30000);
