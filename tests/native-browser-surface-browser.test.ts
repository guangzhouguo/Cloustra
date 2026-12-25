import {test,expect} from 'vitest';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {realNativeBrowser} from './helpers/real-native-browser';
import {dailyChromeUi} from './helpers/daily-chrome-ui';

test('native host pages retain stylesheet layout and search navigation in the console renderer',async()=>{
 const native=await realNativeBrowser(),ui=await dailyChromeUi(native.service,{stream:true}),browser=await chromium.launch();
 const font=readFileSync('tests/fixtures/fonts/IBMPlexSans-Regular.woff2');
 const site=createServer((req,res)=>{if(req.url==='/fixture.woff2'){res.setHeader('Content-Type','font/woff2');res.end(font);return;}res.setHeader('Content-Type','text/html');res.end(req.url?.startsWith('/next')?'<title>Next page fixture</title><p id="next">Linked page arrived</p><a href="/child" target="_blank">Open new page</a>':req.url?.startsWith('/child')?'<title>Child page fixture</title><p id="child">Child page arrived</p>':req.url?.startsWith('/search')?'<title>Search results fixture</title><p id="result">Results arrived</p><a href="/next">Continue to linked page</a>':'<!doctype html><style>@font-face{font-family:NativeFixtureFont;src:url(/fixture.woff2)}.symbol{font:24px NativeFixtureFont}body{margin:0;background:rgb(240,243,249)}.icon{width:24px;height:24px}.search{width:320px;border:0;border-radius:32px;padding:12px;outline:none}.card{display:grid;grid-template-columns:150px 1fr;gap:16px}.panel{border-radius:24px;background:rgb(255,255,255);padding:16px}</style><div class="card"><nav><span class="symbol">search</span><svg class="icon" viewBox="0 0 24 24"><path d="M0 0H24V24H0Z"/></svg></nav><section class="panel"><form action="/search"><input class="search" name="q" aria-label="Search fixture"><button>Search</button></form></section></div><script>window.keys=[];document.addEventListener("keydown",e=>window.keys.push({key:e.key,code:e.code}));window.submits=0;document.addEventListener("submit",()=>window.submits++);</script>');});site.listen(0,'127.0.0.1');await once(site,'listening');
 try{
  const page=await browser.newPage({viewport:{width:1280,height:900}});await page.goto(ui.origin+'/tests/fixtures/chrome-browser-mobile.html');
  await page.getByRole('textbox',{name:'网址或搜索关键词'}).fill('http://127.0.0.1:'+(site.address()as{port:number}).port+'/');await page.getByRole('textbox',{name:'网址或搜索关键词'}).press('Enter');
  const frame=page.frameLocator('iframe:visible');await expect.poll(()=>frame.getByRole('textbox',{name:'Search fixture'}).isVisible(),{timeout:15000}).toBe(true);
  await expect.poll(()=>frame.locator('.symbol').evaluate(()=>[...document.fonts].some(face=>face.family.includes('NativeFixtureFont')&&face.status==='loaded')),{timeout:10000}).toBe(true);
  await expect.poll(()=>frame.locator('.icon').evaluate(n=>({width:n.getBoundingClientRect().width,height:n.getBoundingClientRect().height}))).toEqual({width:24,height:24});
  expect(await frame.locator('.card').evaluate(n=>getComputedStyle(n).display)).toBe('grid');
  expect(await frame.locator('.panel').evaluate(n=>getComputedStyle(n).borderRadius)).toBe('24px');
  await frame.getByRole('textbox',{name:'Search fixture'}).fill('native search');
  const selected=native.service.list({kind:'local'}).tabs[0],source=native.service.host.get('local',selected.tabId);
  await expect.poll(()=>source.evaluate('document.querySelector("input").value')).toBe('native search');
  expect(await frame.getByRole('textbox',{name:'Search fixture'}).evaluate(n=>getComputedStyle(n).outlineStyle)).toBe('none');
  await frame.getByRole('textbox',{name:'Search fixture'}).press('Enter');
  try{await expect.poll(()=>frame.locator('#result').textContent(),{timeout:5000}).toBe('Results arrived');}
  catch(error){console.info('Fixture source state',await source.evaluate('({url:location.href,visible:document.visibilityState,focus:document.hasFocus(),active:document.activeElement?.tagName,value:document.querySelector("input")?.value,sheets:document.styleSheets.length,keys:window.keys,submits:window.submits})'));throw error;}
  await frame.getByRole('link',{name:'Continue to linked page'}).click();
  await expect.poll(()=>frame.locator('#next').textContent(),{timeout:10000}).toBe('Linked page arrived');
  await frame.getByRole('link',{name:'Open new page'}).click();
  await expect.poll(()=>native.service.list({kind:'local'}).tabs.length,{timeout:10000}).toBe(2);
  await expect.poll(()=>frame.locator('#child').textContent(),{timeout:10000}).toBe('Child page arrived');
  expect(await page.getByRole('tab',{name:'Child page fixture'}).getAttribute('aria-selected')).toBe('true');
  expect(await page.getByText('已读取 Mac 最新页面，请核对上次操作；未自动重发。',{exact:true}).count()).toBe(0);
 }finally{await browser.close();await ui.close();await native.close();site.closeAllConnections();await new Promise<void>(resolve=>site.close(()=>resolve()));}
},45000);
