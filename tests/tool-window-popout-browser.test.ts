import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,webkit,type Browser} from 'playwright-core';
let server:ViteDevServer,chrome:Browser,safari:Browser,origin:string;
beforeAll(async()=>{server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();origin=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}`;chrome=await chromium.launch({channel:'chrome',headless:true});safari=await webkit.launch({headless:true});});
afterAll(async()=>{try{await Promise.all([chrome?.close(),safari?.close()]);}finally{await server?.close();}},30000);

it.each(['chrome','webkit'])('preserves the same content, history and source URL during a round trip (%s)',async engine=>{
 const context=await (engine==='chrome'?chrome:safari).newContext(),page=await context.newPage(),requests:string[]=[];
 context.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/'))requests.push(request.url());});
 try{
  await page.goto(origin+'/tests/fixtures/tool-windows.html?privateToken=must-not-copy#pairing');
  await page.getByRole('textbox',{name:'草稿'}).fill('原草稿');
  const [popup]=await Promise.all([page.waitForEvent('popup'),page.getByRole('button',{name:'独立打开',exact:true}).click()]);
  await popup.getByLabel('承载环境').filter({hasText:'独立窗口'}).waitFor();
  expect([...new URL(popup.url()).searchParams.keys()]).toEqual(['butlerToolWindow']);expect(new URL(popup.url()).hash).toBe('');
  const base=new URL((await popup.locator('base').getAttribute('href'))!);expect(base.search).toBe('');expect(base.hash).toBe('');
  await popup.getByRole('textbox',{name:'草稿'}).fill('独立窗口继续写');
  await popup.getByRole('button',{name:'撤销',exact:true}).click();expect(await popup.getByRole('textbox',{name:'草稿'}).inputValue()).toBe('原草稿');
  await popup.getByRole('button',{name:'重做',exact:true}).click();
  await page.getByRole('button',{name:'背景操作 0',exact:true}).click();
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  await expect.poll(()=>popup.locator('html').getAttribute('data-theme')).toBe('dark');
  await popup.getByRole('button',{name:'返回网页',exact:true}).click();
  await page.getByRole('textbox',{name:'草稿'}).waitFor();
  expect(await page.getByRole('textbox',{name:'草稿'}).inputValue()).toBe('独立窗口继续写');
  expect(await page.getByLabel('内容挂载次数').textContent()).toBe('1');
  expect(await page.getByRole('button',{name:'背景操作 1',exact:true}).isVisible()).toBe(true);expect(requests).toEqual([]);
 }finally{await context.close();}
},20000);

it.each(['close','reload','navigate','reclaim'])('recovers the same unsaved content after popup %s',async action=>{
 const context=await chrome.newContext(),page=await context.newPage();
 try{
  await page.goto(origin+'/tests/fixtures/tool-windows.html');
  const [popup]=await Promise.all([page.waitForEvent('popup'),page.getByRole('button',{name:'独立打开',exact:true}).click()]);
  await popup.getByLabel('承载环境').filter({hasText:'独立窗口'}).waitFor();
  await popup.getByRole('textbox',{name:'草稿'}).fill('未保存');
  if(action==='close')await popup.close();else if(action==='reload')await popup.reload();else if(action==='navigate')await popup.goto(origin+'/tests/fixtures/tool-windows.html?butlerToolWindow=invalid');else await page.getByRole('button',{name:'找回工具'}).click();
  await page.getByRole('textbox',{name:'草稿'}).waitFor();
  expect(await page.getByRole('textbox',{name:'草稿'}).inputValue()).toBe('未保存');expect(await page.getByLabel('内容挂载次数').textContent()).toBe('1');
 }finally{await context.close();}
},20000);

it('reuses a carrier instead of making multiple copies of an open editor',async()=>{
 const context=await chrome.newContext(),page=await context.newPage();
 try{
  await page.goto(origin+'/tests/fixtures/tool-windows.html');
  const [popup]=await Promise.all([page.waitForEvent('popup'),page.getByRole('button',{name:'独立打开',exact:true}).click()]);
  await popup.getByLabel('承载环境').filter({hasText:'独立窗口'}).waitFor();
  await popup.getByRole('textbox',{name:'草稿'}).fill('唯一草稿');
  await popup.getByRole('button',{name:'独立打开',exact:true}).click();
  expect(context.pages()).toHaveLength(2);expect(await popup.getByRole('textbox',{name:'草稿'}).inputValue()).toBe('唯一草稿');
  await page.getByRole('button',{name:'找回工具'}).click();
  expect(await page.getByRole('textbox',{name:'草稿'}).inputValue()).toBe('唯一草稿');
 }finally{await context.close();}
});

it.each(['blocked','inaccessible','style','timeout'])('keeps the original editor usable when popout is %s',async failure=>{
 const context=await chrome.newContext(),page=await context.newPage();page.setDefaultTimeout(11000);
 try{
  await page.goto(origin+'/tests/fixtures/tool-windows.html');await page.getByRole('textbox',{name:'草稿'}).fill('原稿');
  if(failure==='blocked')await page.evaluate(()=>{window.open=()=>null;});
  if(failure==='inaccessible')await page.evaluate(()=>{const open=window.open.bind(window);window.open=(...args)=>{const child=open(...args);return child&&new Proxy(child,{get(target,key){if(key==='document')throw new DOMException('isolated','SecurityError');const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});};});
  if(failure==='timeout')await context.route('**/tool-windows.html?butlerToolWindow=*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Unready shell</title>'}));
  if(failure==='style'){
   await context.route('**/window-style.css',route=>route.fulfill({contentType:'text/css',body:':root{--fixture-style:1}'}));
   await page.evaluate(()=>new Promise<void>(resolve=>{const link=document.createElement('link');link.rel='stylesheet';link.href='/window-style.css';link.onload=()=>resolve();document.head.append(link);}));
   await context.route('**/window-style.css',route=>route.request().frame().page()===page?route.fulfill({contentType:'text/css',body:':root{--fixture-style:1}'}):route.abort());
  }
  await page.getByRole('button',{name:'独立打开',exact:true}).click();
  await page.getByRole('status').filter({hasText:'保留'}).waitFor();
  expect(await page.getByRole('textbox',{name:'草稿'}).inputValue()).toBe('原稿');await page.getByRole('textbox',{name:'草稿'}).fill('还可继续编辑');
  expect(await page.getByLabel('内容挂载次数').textContent()).toBe('1');
 }finally{await context.close();}
},17000);

it('never boots an application or credentials flow from an orphaned or malformed shell',async()=>{
 const context=await chrome.newContext(),page=await context.newPage(),requests:string[]=[];context.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/'))requests.push(request.url());});
 try{for(const id of ['invalid','11111111-1111-4111-8111-111111111111']){await page.goto(origin+`/tests/fixtures/tool-windows.html?butlerToolWindow=${id}`);await page.getByText('请从原云舱窗口独立打开工具。',{exact:true}).waitFor();expect(await page.getByRole('textbox').count()).toBe(0);}expect(requests).toEqual([]);}finally{await context.close();}
});
it('recovers the same instance before a native carrier closes and ignores other identifiers',async()=>{const context=await chrome.newContext(),page=await context.newPage();try{await page.goto(origin+'/tests/fixtures/tool-windows.html');await page.getByRole('textbox',{name:'草稿'}).fill('原生关闭前的草稿');const [popup]=await Promise.all([page.waitForEvent('popup'),page.getByRole('button',{name:'独立打开',exact:true}).click()]);await popup.getByRole('textbox',{name:'草稿'}).waitFor();const id=await popup.locator('[data-tool-window-mount]').getAttribute('data-tool-window-mount');await page.evaluate(()=>window.dispatchEvent(new CustomEvent('butler-native-tool-window-return',{detail:{id:'22222222-2222-4222-8222-222222222222'}})));expect(await popup.getByRole('textbox',{name:'草稿'}).inputValue()).toBe('原生关闭前的草稿');await page.evaluate(id=>window.dispatchEvent(new CustomEvent('butler-native-tool-window-return',{detail:{id}})),id);await page.getByRole('textbox',{name:'草稿'}).waitFor();expect(await page.getByRole('textbox',{name:'草稿'}).inputValue()).toBe('原生关闭前的草稿');expect(await page.getByLabel('内容挂载次数').textContent()).toBe('1');}finally{await context.close();}},15000);
it('acknowledges intentionally closed content after the mount has been removed',async()=>{const context=await chrome.newContext(),page=await context.newPage();try{await page.goto(origin+'/tests/fixtures/tool-windows.html?frame&generic');const [popup]=await Promise.all([page.waitForEvent('popup'),page.getByRole('button',{name:'独立打开',exact:true}).click()]);await popup.getByRole('button',{name:'关闭窗口',exact:true}).waitFor();const id=await popup.locator('[data-tool-window-mount]').getAttribute('data-tool-window-mount');await Promise.all([popup.waitForEvent('close'),popup.getByRole('button',{name:'关闭窗口',exact:true}).click({noWaitAfter:true})]);await expect.poll(()=>page.locator('[data-tool-window-mount]').count()).toBe(0);const safe=await page.evaluate(id=>{const detail:any={id};window.dispatchEvent(new CustomEvent('butler-native-tool-window-return',{detail}));return detail.safeToClose===true;},id);expect(safe).toBe(true);}finally{await context.close();}},15000);
