import {randomUUID} from 'node:crypto';
import {packChromeWire} from '../src/shared/chrome-wire';
import {expect,test} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium,webkit} from 'playwright-core';
import {StandaloneBrowserService} from '../src/server/browser/standalone/service';
import {LocalBrowserBackend} from '../src/server/browser/local-only';
import {dailyChromeUi} from './helpers/daily-chrome-ui';

// Synthetic controls only: no CAPTCHA or challenge solver is used here.
test.each(['chromium','webkit'] as const)('%s renders an isolated cross-site document and routes its input to that document',async engine=>{
 const dir=await mkdtemp(join(tmpdir(),'butler-embedded-')),service=new StandaloneBrowserService({profileDir:join(dir,'profile')});
 const site=createServer((q,r)=>{r.setHeader('Content-Type','text/html');const port=(site.address() as any).port;
  if(q.url==='/theme.css'){r.setHeader('Content-Type','text/css');r.end('button{color:rgb(17,34,51)}@media(max-width:320px){button{background:rgb(40,80,120)}}');return;}
  if(q.url==='/pixel.png'){r.setHeader('Content-Type','image/png');r.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jrXcAAAAASUVORK5CYII=','base64'));return;}
  if(q.url==='/nested'){r.end('<!doctype html><button id=nested>Nested action</button><output id=answer>nested before</output><script>nested.onclick=()=>answer.textContent="nested after";</script>');return;}
  if(q.url==='/replacement'){r.end('<!doctype html><link rel=stylesheet href=/theme.css><button id=replacement>New embedded document</button><img id=replacementImage src=/pixel.png>');return;}
  if(q.url==='/child'){r.end('<!doctype html><style>body{margin:4px}iframe{height:60px;width:270px}</style><link rel=stylesheet href=/theme.css><button id=go>Embedded action</button><input id=field aria-label="Embedded field"><output id=result>before</output><div id=check role=checkbox aria-checked=false>Ordinary checkbox</div><img id=picture src=/pixel.png><iframe id=inner src=/nested></iframe><div style="height:600px"></div><output id=loaded>not loaded</output><script>document.addEventListener("scroll",()=>loaded.textContent="child loaded");window.websiteExecuted=true;check.onclick=()=>{check.setAttribute("aria-checked","true");result.textContent="checked"};go.onclick=()=>result.textContent="clicked in source";field.oninput=()=>result.textContent="typed "+field.value;</script>');return;}
  r.end(`<!doctype html><style>body{margin:0}button{color:red}iframe{width:300px;height:220px;border:2px solid black}</style><button id=go>Top action</button><iframe id=embedded src="http://${engine==='webkit'?'127.0.0.1':'localhost'}:${port}/child"></iframe><output id=result>parent unchanged</output>`);
 });await new Promise<void>(r=>site.listen(0,r));const ui=await dailyChromeUi(new LocalBrowserBackend(service)),browser=await({chromium,webkit}[engine]).launch();
 try{const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true}),commands:any[]=[];page.on('request',r=>{if(r.url().endsWith('/chrome/command'))commands.push(...(r.postDataJSON().commands??[r.postDataJSON()]));});await page.goto(ui.origin+'/tests/fixtures/chrome-browser-mobile.html');await page.getByRole('textbox',{name:'网址或搜索关键词'}).fill('http://127.0.0.1:'+(site.address() as any).port);await page.getByRole('textbox',{name:'网址或搜索关键词'}).press('Enter');
  const top=page.frameLocator('iframe:visible'),child=top.frameLocator('#embedded');
  await expect.poll(()=>child.locator('#go').count(),{timeout:15000}).toBe(1);
  await expect.poll(()=>child.locator('#go').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(17, 34, 51)');
  await expect.poll(()=>child.locator('#go').evaluate(n=>getComputedStyle(n).backgroundColor)).toBe('rgb(40, 80, 120)');
  expect(await child.locator('body').evaluate(()=>!!(window as any).websiteExecuted)).toBe(false);
  await child.locator('#go').click();await expect.poll(()=>child.locator('#result').textContent()).toBe('clicked in source');
  await child.locator('#field').fill('hello');await expect.poll(()=>child.locator('#result').textContent()).toBe('typed hello');
  expect(await top.locator('#result').textContent()).toBe('parent unchanged');
  await expect.poll(()=>child.locator('#picture').evaluate((n:HTMLImageElement)=>n.naturalWidth)).toBe(1);
  await child.locator('#check').click();await expect.poll(()=>child.locator('#result').textContent()).toBe('checked');
  // A frame's initial binding can precede framenavigated, producing close +
  // reinitialization for the same document without any parent-node delta.
  const source=service.host.get('local',service.list({kind:'local'}).tabs[0].tabId),frameDocumentId=(await top.locator('#embedded').getAttribute('data-chrome-embedded'))!;
  const childSnapshot=(source.preview as any).frames.get(frameDocumentId).model.snapshot();
  source.accept({kind:'source.frame',documentId:source.nativeDocumentId!,frameDocumentId,event:'closed',data:''});
  await expect.poll(()=>child.locator('#go').count()).toBe(0);source.accept({kind:'source.frame',documentId:source.nativeDocumentId!,frameDocumentId,event:'initial',data:JSON.stringify(packChromeWire(childSnapshot))});
  await expect.poll(()=>child.locator('#go').count()).toBe(1);
  const old=commands.findLast(c=>c.action.frameDocumentId);
  const inner=child.frameLocator('#inner');await inner.locator('#nested').click();await expect.poll(()=>inner.locator('#answer').textContent()).toBe('nested after');
  const before=await source.evaluate('scrollY');await child.locator('body').evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));await expect.poll(()=>child.locator('#loaded').textContent()).toBe('child loaded');expect(await source.evaluate('scrollY')).toBe(before);expect(commands.findLast(c=>c.action.kind==='loadMore')?.action.frameDocumentId).toBeTruthy();await source.evaluate('document.querySelector("#embedded").src="http://localhost:'+(site.address() as any).port+'/replacement"');
  await expect.poll(()=>child.locator('#replacement').textContent(),{timeout:5000}).toBe('New embedded document');
  expect(await child.locator('#go').count()).toBe(0);await expect.poll(()=>child.locator('#replacementImage').evaluate((n:HTMLImageElement)=>n.naturalWidth)).toBe(1);
  await expect.poll(()=>child.locator('#replacement').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(17, 34, 51)');
  const rejected=await page.request.post(ui.origin+'/api/browser/chrome/command',{data:{...old,requestId:randomUUID(),seq:commands.at(-1).seq+1}});expect(rejected.status()).toBe(409);
  expect(await child.locator('#replacement').textContent()).toBe('New embedded document');
 }finally{await browser.close();await ui.close();await service.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));await rm(dir,{recursive:true,force:true});}
},30000);

test.each(['data','blob'] as const)('renders website-created %s documents without copying website scripts',async scheme=>{
 const dir=await mkdtemp(join(tmpdir(),'butler-generated-child-')),service=new StandaloneBrowserService({profileDir:join(dir,'profile')});
 const html='<!doctype html><button id=go>Generated child action</button><output id=result>before</output><script>go.onclick=()=>result.textContent="after";</script>';
 const site=createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.end('<!doctype html><iframe id=generated></iframe><script>generated.src='+ (scheme==='data'?JSON.stringify('data:text/html;base64,'+Buffer.from(html).toString('base64')):'URL.createObjectURL(new Blob([atob('+JSON.stringify(Buffer.from(html).toString('base64'))+')],{type:"text/html"}))')+';</script>');});
 await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));const ui=await dailyChromeUi(new LocalBrowserBackend(service)),browser=await chromium.launch();
 try{const page=await browser.newPage({viewport:{width:390,height:844}});await page.goto(ui.origin+'/tests/fixtures/chrome-browser-mobile.html');const address=page.getByRole('textbox',{name:'网址或搜索关键词'});await address.fill('http://127.0.0.1:'+(site.address() as any).port);await address.press('Enter');const top=page.frameLocator('iframe:visible');await top.locator('iframe#generated').waitFor();const child=top.frameLocator('#generated');await child.locator('#go').click();await expect.poll(()=>child.locator('#result').textContent()).toBe('after');expect(await child.locator('body').evaluate(()=>document.scripts.length)).toBe(0);
 }finally{await browser.close();await ui.close();await service.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));await rm(dir,{recursive:true,force:true});}
},30000);
