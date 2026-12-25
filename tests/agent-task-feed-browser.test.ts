import {beforeAll,afterAll,it,expect} from 'vitest';
import {readFile,mkdir} from 'node:fs/promises';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Page} from 'playwright-core';
import {feedFixture} from './fixtures/agent-task-feed-data';
let server:ViteDevServer,browser:Browser,base:string,cover:string;
beforeAll(async()=>{
 await mkdir('.local/card-feed-verification',{recursive:true});
 cover='data:image/png;base64,'+(await readFile('tests/fixtures/agent-feed-assets/landscape.png')).toString('base64');
 server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();base='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port;
 browser=await chromium.launch({channel:'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
async function fixture(page:Page,{broken=false,offline=false,empty=false}={}){
 const data=feedFixture(broken?'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB':cover),posts:string[]=[],reads:string[]=[],errors:string[]=[],external:string[]=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()==='POST')posts.push(r.url());});
 await page.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!==base){external.push(u.href);return route.abort();}return route.continue();});
 await page.route('**/api/**',async route=>{
  const raw=new URL(route.request().url()).pathname;if(raw.endsWith('/preview')&&/%3A/i.test(raw))return route.fulfill({status:403,json:{error:'public route denied'}});
  const path=decodeURIComponent(raw);let value:unknown={available:false};
  if(path.endsWith('/capabilities'))value=data.capabilities;
  else if(path==='/api/agent-tasks')value=empty?{tasks:[],warnings:[]}:data.list;
  else if(path.startsWith('/api/agent-tasks/')){reads.push(path);if(offline)return route.fulfill({status:503,json:{error:'unavailable'}});const snapshot=data.snapshots.find(s=>path.endsWith('/'+s.task.id)||path.endsWith('/'+s.task.id+'/preview'));value=path.endsWith('/preview')&&snapshot?{objective:snapshot.task.objective,result:snapshot.task.result,files:snapshot.evidence.files}:snapshot??{events:[]};}
  return route.fulfill({json:value});
 });
 page.setDefaultTimeout(9000);await page.goto(base+'/tests/fixtures/multi-agent-tutorial.html');
 return {data,reads,posts,errors,external};
}
async function cardsDoNotOverlap(page:Page){
 const boxes=await page.locator('.agent-feed-card').evaluateAll(nodes=>nodes.map(n=>{const r=n.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height};}));
 expect(boxes.length).toBeGreaterThan(5);
 for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){
  const a=boxes[i],b=boxes[j];expect(a.right<=b.x+1||b.right<=a.x+1||a.bottom<=b.y+1||b.bottom<=a.y+1).toBe(true);
 }
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 return boxes;
}
it.each([1280,768,390,320])('packs image, document and text cards at width %i without overlap or horizontal overflow',async width=>{
 const page=await browser.newPage({viewport:{width,height:1000}});try{
  const seen=await fixture(page);await page.getByRole('img',{name:/文档缩略：product-brief/}).waitFor();
  await expect.poll(()=>page.locator('.image-cover img').evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBe(640);
  const boxes=await cardsDoNotOverlap(page),columns=new Set(boxes.map(b=>Math.round(b.x)));
  expect(columns.size).toBe(width===320?1:width>=1280?4:2);
  expect(new Set(boxes.map(b=>Math.round(b.height))).size).toBeGreaterThan(3);
  const fonts=await page.locator('.agent-feed-card h3').evaluateAll(nodes=>nodes.map(n=>getComputedStyle(n).fontSize));expect(new Set(fonts).size).toBeGreaterThan(1);
  await page.screenshot({path:`.local/card-feed-verification/feed-${width}.png`});
  expect(seen.reads.every(path=>path.endsWith('/preview'))).toBe(true);expect(seen.posts).toEqual([]);expect(seen.external).toEqual([]);expect(seen.errors).toEqual([]);
 }finally{await page.close();}
},30000);
it('opens real task details with the keyboard, restores the feed, and preserves the tutorial flow',async()=>{
 const page=await browser.newPage({viewport:{width:1280,height:900}});try{
  const seen=await fixture(page);const first=page.locator('.agent-feed-card').first();await first.waitFor();await first.focus();await page.keyboard.press('Enter');
  await page.getByRole('heading',{name:/周末，去山野走走/}).waitFor();expect(await page.locator('.agent-feed-grid').count()).toBe(0);
  await page.getByRole('button',{name:/返回任务/}).click();await page.locator('.agent-feed-card').first().waitFor();
  await page.getByRole('button',{name:'打开 Multi Agent 教程'}).click();await page.getByRole('heading',{name:'从一个清楚的目标开始'}).waitFor();await page.keyboard.press('Escape');
  expect(await page.locator('.agent-feed-card').count()).toBe(8);await cardsDoNotOverlap(page);expect(seen.posts).toEqual([]);expect(seen.errors).toEqual([]);
 }finally{await page.close();}
},30000);
it('falls back after a broken image or preview read and keeps all task cards usable',async()=>{
 for(const options of [{broken:true},{offline:true}]){const page=await browser.newPage({viewport:{width:390,height:844}});try{
  const seen=await fixture(page,options);await page.locator('.agent-feed-card').first().waitFor();await expect.poll(()=>seen.reads.length).toBeGreaterThan(0);
  await expect.poll(()=>page.locator('.image-cover').count()).toBe(0);expect(await page.locator('.agent-feed-card').count()).toBe(8);await cardsDoNotOverlap(page);expect(seen.posts).toEqual([]);expect(seen.errors).toEqual([]);
 }finally{await page.close();}}
},30000);
it('keeps filters, dark mode, narrow resizing and empty states readable',async()=>{
 const page=await browser.newPage({viewport:{width:1280,height:900},reducedMotion:'reduce'});try{
  const seen=await fixture(page);await page.getByRole('img',{name:/文档缩略：product-brief/}).waitFor();await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  await page.setViewportSize({width:390,height:844});await cardsDoNotOverlap(page);await page.screenshot({path:'.local/card-feed-verification/feed-dark-phone.png'});
  await page.getByRole('button',{name:/进行中/}).click();expect(await page.locator('.agent-feed-card').count()).toBe(1);
  await page.getByRole('button',{name:/已结束/}).click();expect(await page.locator('.agent-feed-card').count()).toBe(1);expect(seen.posts).toEqual([]);
 }finally{await page.close();}
 const empty=await browser.newPage();try{await fixture(empty,{empty:true});await empty.getByRole('heading',{name:'这里还没有任务'}).waitFor();expect(await empty.getByRole('button',{name:'新任务',exact:true}).isEnabled()).toBe(true);}finally{await empty.close();}
},30000);
