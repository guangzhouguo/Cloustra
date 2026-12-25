import {expect,test} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium,webkit} from 'playwright-core';
import {StandaloneBrowserService} from '../src/server/browser/standalone/service';
import {dailyChromeUi} from './helpers/daily-chrome-ui';
import {realDailyChrome} from './helpers/real-daily-chrome';
async function fixture(html:string,kind:'chromium'|'webkit'='chromium',daily=false){
 const directory=await mkdtemp(join(tmpdir(),'butler-components-'));
 let real:Awaited<ReturnType<typeof realDailyChrome>>|undefined,service:StandaloneBrowserService|NonNullable<typeof real>['service']|undefined,ui:Awaited<ReturnType<typeof dailyChromeUi>>|undefined,browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
 const site=createServer((q,r)=>{if(q.url==='/late.css'){r.setHeader('Content-Type','text/css');setTimeout(()=>r.end('button{color:rgb(10,80,150)}'),500);return;}r.setHeader('Content-Type','text/html;charset=utf-8');r.end(html);});
 const close=async()=>{await browser?.close();await ui?.close();if(real)await real.close();else await service?.close();site.closeAllConnections();if(site.listening)await new Promise<void>(r=>site.close(()=>r()));await rm(directory,{recursive:true,force:true});};
 try{
  real=daily?await realDailyChrome():undefined;service=real?.service??new StandaloneBrowserService({profileDir:join(directory,'profile')});
  await new Promise<void>((resolve,reject)=>{site.once('error',reject);site.listen(0,'127.0.0.1',resolve);});
  ui=await dailyChromeUi(service,{stream:true});browser=await({chromium,webkit}[kind]).launch();
  const page=await browser.newPage({viewport:{width:390,height:844}}),current=service;
  await page.goto(ui.origin+'/tests/fixtures/chrome-browser-mobile.html');
  await page.getByRole('textbox',{name:'网址或搜索关键词'}).fill('http://127.0.0.1:'+(site.address() as any).port);
  await page.getByRole('textbox',{name:'网址或搜索关键词'}).press('Enter');
  await expect.poll(()=>current.list({kind:'local'}).tabs.length,{timeout:15000}).toBe(1);
  await expect.poll(()=>page.locator('.chrome-browser').getAttribute('data-status'),{timeout:15000}).toBe('ready');
  return {page,frame:page.frameLocator('iframe:visible'),service:current,source:()=>current.host.get('local',current.list({kind:'local'}).tabs[0].tabId),close};
 }catch(error){await close();throw error;}
}
test.each(['chromium','webkit','daily-chrome'] as const)('%s preserves hidden shadow dialogs and rich passive text without adding gray blocks',async engine=>{
 const f=await fixture('<!doctype html><style>body{margin:0}p{margin:0}</style><g-dialog id="dialog"><span>hidden dialog text</span></g-dialog><div contenteditable="true"><b id="rich">Rich search result</b><nobr>Keep line</nobr></div><p id="result">Result below</p><script>document.querySelector("g-dialog").attachShadow({mode:"open"}).innerHTML="<style>:host{display:none}</style><slot></slot>"</script>',engine==='daily-chrome'?'chromium':engine,engine==='daily-chrome');
 try{await expect.poll(()=>f.frame.locator('#rich').textContent()).toBe('Rich search result');expect(await f.frame.locator('g-dialog').evaluate(n=>getComputedStyle(n).display)).toBe('none');expect(await f.frame.locator('#result').evaluate(n=>n.getBoundingClientRect().top)).toBeLessThan(80);expect(await f.frame.locator('[data-chrome-full]').count()).toBe(0);}finally{await f.close();}
},30000);
test('shadow slots, scoped styles, live adopted CSS and native clicks use the same local document',async()=>{
 const f=await fixture('<!doctype html><style>button{color:red}</style><x-card id="card"><span slot="title">Slotted title</span></x-card><button id="outside">Outside</button><script>const root=document.querySelector("x-card").attachShadow({mode:"open"});root.innerHTML="<slot name=title></slot><button id=go>Inside</button><p id=answer>before</p><a id=child href=/child target=_blank>New page</a>";window.sheet=new CSSStyleSheet();sheet.replaceSync("button{color:rgb(17,34,51)}");root.adoptedStyleSheets=[sheet];root.querySelector("button").onclick=()=>{root.querySelector("p").textContent="after native click"};</script>');
 try{await expect.poll(()=>f.frame.locator('#go').textContent()).toBe('Inside');expect(await f.frame.locator('#go').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(17, 34, 51)');expect(await f.frame.locator('#outside').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(255, 0, 0)');expect(await f.frame.locator('slot').evaluate((n:HTMLSlotElement)=>n.assignedNodes().map(v=>v.textContent).join(''))).toBe('Slotted title');await f.source().evaluate('window.sheet.replaceSync("button{color:rgb(30,60,90)}")');await expect.poll(()=>f.frame.locator('#go').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(30, 60, 90)');await f.frame.locator('#go').click();await expect.poll(()=>f.frame.locator('#answer').textContent()).toBe('after native click');expect(await f.frame.locator('[data-chrome-full]').count()).toBe(0);const url=new URL('/child',f.source().state.url).href;await f.frame.locator('#child').click();await expect.poll(()=>f.page.getByRole('textbox',{name:'网址或搜索关键词'}).inputValue()).toBe(url);}finally{await f.close();}
},30000);

test('hidden source-only frames do not become visible placeholders',async()=>{
 const f=await fixture('<!doctype html><style>iframe{display:none}body{margin:0}</style><iframe srcdoc="hidden"></iframe><iframe style="display:block;width:0;height:0;border:0" srcdoc="zero"></iframe><p id="result">Visible result</p>');
 try{await expect.poll(()=>f.frame.locator('#result').textContent()).toBe('Visible result');expect(await f.frame.locator('#result').evaluate(n=>n.getBoundingClientRect().top)).toBeLessThan(30);expect(await f.frame.locator('[data-chrome-full]:visible').count()).toBe(0);}finally{await f.close();}
},30000);
test('shadow form controls submit and select without losing the inner event target',async()=>{
 const f=await fixture('<!doctype html><x-form></x-form><output id=live>no input</output><script>const root=document.querySelector("x-form").attachShadow({mode:"open"});root.innerHTML="<form><input id=query><select id=choice><option>a</option><option>b</option></select><button>Submit</button></form><p id=answer>before</p>";root.querySelector("select").onchange=()=>root.querySelector("p").textContent="chosen "+root.querySelector("select").value;document.addEventListener("input",e=>document.querySelector("#live").textContent=e.composedPath()[0].value);root.querySelector("form").onsubmit=e=>{e.preventDefault();root.querySelector("p").textContent="searched "+root.querySelector("input").value};</script>');
 try{await expect.poll(()=>f.frame.locator('#query').count()).toBe(1);await f.frame.locator('#choice').selectOption('b');await expect.poll(()=>f.frame.locator('#answer').textContent()).toBe('chosen b');await f.frame.locator('#query').fill('keyword');await expect.poll(()=>f.frame.locator('#live').textContent()).toBe('keyword');await f.frame.locator('#query').press('Enter');await expect.poll(()=>f.frame.locator('#answer').textContent()).toBe('searched keyword');}finally{await f.close();}
},30000);

test.each(['same-origin','cross-origin'] as const)('preserves a delayed %s shadow stylesheet',async mode=>{
 const css=createServer((_q,r)=>{r.setHeader('Content-Type','text/css');setTimeout(()=>r.end('button{color:rgb(10,80,150)}'),500);});await new Promise<void>(r=>css.listen(0,'127.0.0.1',r));
 const href=mode==='same-origin'?'/late.css':'http://127.0.0.1:'+(css.address() as any).port+'/late.css';let f:Awaited<ReturnType<typeof fixture>>|undefined;
 try{f=await fixture('<!doctype html><x-sheet></x-sheet><script>document.querySelector("x-sheet").attachShadow({mode:"open"}).innerHTML="<link rel=stylesheet href='+href+'><button id=themed>Themed button</button>"</script>');const current=f;await expect.poll(()=>current.source().evaluate('getComputedStyle(document.querySelector("x-sheet").shadowRoot.querySelector("button")).color')).toBe('rgb(10, 80, 150)');await expect.poll(()=>current.frame.locator('#themed').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(10, 80, 150)');}finally{await f?.close();css.closeAllConnections();await new Promise<void>(r=>css.close(()=>r()));}
},30000);
test('source-only controls retain their projected element type when made visible',async()=>{
 const f=await fixture('<!doctype html><video id=movie style="display:none;width:200px;height:100px"></video><input id=file type=file style="display:none"><p id=ready>ready</p>');
 try{await expect.poll(()=>f.frame.locator('#ready').count()).toBe(1);await f.source().evaluate('document.querySelector("#movie").style.display="block";document.querySelector("#file").style.display="block"');await expect.poll(()=>f.frame.locator('#movie').evaluate(n=>[n.tagName,getComputedStyle(n).display])).toEqual(['BUTTON','block']);expect(await f.frame.locator('#file').evaluate(n=>n.tagName)).toBe('INPUT');}finally{await f.close();}
},30000);
test('a slotted native select emits exactly one change operation',async()=>{
 const f=await fixture('<!doctype html><x-slot><select id=choice><option>a</option><option>b</option></select></x-slot><p id=answer>before</p><script>window.choices=0;document.querySelector("x-slot").attachShadow({mode:"open"}).innerHTML="<slot></slot>";document.querySelector("select").onchange=()=>document.querySelector("p").textContent="changes "+(++window.choices)</script>');
 try{await expect.poll(()=>f.frame.locator('#choice').count()).toBe(1);await f.frame.locator('#choice').selectOption('b');await expect.poll(()=>f.source().evaluate('window.choices')).toBeGreaterThan(0);await new Promise(r=>setTimeout(r,200));expect(await f.source().evaluate('window.choices')).toBe(1);}finally{await f.close();}
},30000);
test('clicking a shadow descendant activates its clickable host',async()=>{
 const f=await fixture('<!doctype html><x-action role=button></x-action><p id=answer>before</p><script>const n=document.querySelector("x-action");n.attachShadow({mode:"open"}).innerHTML="<span id=inner>Activate host</span>";n.onclick=()=>document.querySelector("p").textContent="activated"</script>');
 try{await expect.poll(()=>f.frame.locator('#inner').count()).toBe(1);await f.frame.locator('#inner').click();await expect.poll(()=>f.frame.locator('#answer').textContent()).toBe('activated');}finally{await f.close();}
},30000);
test('projection limits never make a native attachShadow call throw',async()=>{
 const f=await fixture('<!doctype html><p id=ready>ready</p>');
 try{await expect.poll(()=>f.frame.locator('#ready').count()).toBe(1);const result=await f.source().evaluate('(()=>{let created=0,error="";try{for(let i=0;i<257;i++){const n=document.createElement("x-many");document.body.append(n);n.attachShadow({mode:"open"});created++;}}catch(e){error=e.message;}return {created,error};})()');expect(result).toEqual({created:257,error:''});}finally{await f.close();}
},30000);
test.each(['chromium','webkit'] as const)('%s uses standards layout and case-sensitive classes like the source',async engine=>{
 const f=await fixture('<!doctype html><style>.MathJax{display:inline;white-space:nowrap}.mathjax{font-size:18px}</style><div class=mathjax id=title>Flexible Proposal Distributions for Gravitational Wave Population Inference with Gaussian Mixture Models</div>',engine);
 try{
  // Session readiness precedes the streamed document's first rendered frame.
  // Wait for that frame before asserting layout, rather than testing Vitest's
  // one-second default polling budget as an accidental transport deadline.
  await f.frame.locator('#title').waitFor({state:'visible',timeout:15000});
  expect(await f.source().evaluate('document.compatMode')).toBe('CSS1Compat');expect(await f.frame.locator('#title').evaluate(n=>({mode:document.compatMode,display:getComputedStyle(n).display,space:getComputedStyle(n).whiteSpace,width:n.getBoundingClientRect().width}))).toEqual({mode:'CSS1Compat',display:'block',space:'normal',width:374});
 }finally{await f.close();}
},30000);
test('links retain link styling while navigation stays on the owned source',async()=>{
 const f=await fixture('<!doctype html><style>a[href]{color:rgb(12,34,56)}</style><a id=link href="https://example.com/owned" onclick="event.preventDefault();document.querySelector(&quot;#answer&quot;).textContent=&quot;source clicked&quot;">Source link</a><p id=answer>before</p>');
 try{await expect.poll(()=>f.frame.locator('#link').count()).toBe(1);await expect.poll(()=>f.frame.locator('#link').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(12, 34, 56)');expect(await f.frame.locator('#link').getAttribute('href')).toBe('#');await f.frame.locator('#link').click();await expect.poll(()=>f.frame.locator('#answer').textContent()).toBe('source clicked');expect(await f.frame.locator('#link').evaluate(()=>location.pathname)).toContain('/tools/chrome-surface/');}finally{await f.close();}
},30000);
test('site components that shadow style do not stop the page data stream',async()=>{
 const f=await fixture('<!doctype html><p id=ready>ready</p>');
 try{
  await expect.poll(()=>f.frame.locator('#ready').textContent()).toBe('ready');
  await f.source().evaluate(`(()=>{customElements.define('x-own-style',class extends HTMLElement{get style(){return {siteOwned:true}}});const n=document.createElement('x-own-style');n.id='styled';n.setAttribute('style','color:rgb(12,34,56);display:block');n.textContent='Component content';document.body.append(n);})()`);
  await expect.poll(()=>f.frame.locator('#styled').count()).toBe(1);
  expect(await f.frame.locator('#styled').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(12, 34, 56)');
  await f.source().evaluate('document.querySelector("#ready").textContent="continued streaming"');
  await expect.poll(()=>f.frame.locator('#ready').textContent()).toBe('continued streaming');
  expect(await f.source().evaluate('window.__butlerChromeCollector.active')).toBe(true);
 }finally{await f.close();}
},30000);
test('reinstalling a stopped collector releases the old DOM references',async()=>{
 const f=await fixture('<!doctype html><p id=ready>ready</p>');
 try{await expect.poll(()=>f.frame.locator('#ready').count()).toBe(1);await f.source().evaluate(`(()=>{window.previousCollector=window.__butlerChromeCollector;window.previousRootId=previousCollector.snapshot()[0].id;for(let i=0;i<257;i++){const n=document.createElement('x-overflow');document.body.append(n);n.attachShadow({mode:'open'});}document.querySelectorAll('x-overflow').forEach(n=>n.remove());})()`);await f.source().command({kind:'resync'});await expect.poll(()=>f.source().evaluate('!!window.__butlerChromeCollector?.active')).toBe(true);expect(await f.source().evaluate('previousCollector.node(previousRootId)===undefined')).toBe(true);}finally{await f.close();}
},30000);
