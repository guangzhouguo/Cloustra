import {openMspaceCollections} from './fixtures/mspace-navigation';
import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {createServer as httpServer} from 'node:http';
import express from 'express';
import {chromium,webkit} from 'playwright-core';
import {existsSync} from 'node:fs';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {UwDocuments} from '../src/server/uw/documents';
import {FileManager} from '../src/server/uw/file-manager';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
it('browses app categories, saves host rules and manual references, and opens the original editor at mobile widths',async()=>{
 const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222',dir=await mkdtemp(join(tmpdir(),'manager-ui-'));
 const docs=new UwDocuments({directory:join(dir,'documents')}),path=join(dir,'潮汐.txt');await writeFile(path,'research notes');const document=await docs.open(thread,path);
 const otherDocument=await docs.openBytes(other,Buffer.from('other notes'),'另一会话.txt');
 const manager=new FileManager(docs,undefined,{settingsPath:join(dir,'manager.json'),provenance:async()=>['safari']});
 const defaults=await manager.settings();
 expect(defaults.pins).toEqual(process.platform==='darwin'?['safari','wps','nutstore']:['wps','nutstore','vscode']);
 // An existing user's saved categories survive a change of host platform.
 await manager.updateSettings({...defaults,pins:['safari','wps','nutstore']});
 const app=express();app.use(express.json());app.use('/api/uw',uwDocumentRoutes({documents:docs,fileManager:{settingsPath:join(dir,'manager.json'),sessionLabels:()=>new Map([[other,{title:'季报校订',projectName:'海洋研究'}]]),provenance:async()=>['safari']}as any}));
 app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
 const api=httpServer(app);await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':`http://127.0.0.1:${(api.address()as {port:number}).port}`}},logLevel:'silent'});await server.listen();const browser=await chromium.launch({headless:true,channel:'chrome'});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true});const page=await context.newPage();page.setDefaultTimeout(5000);const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as any).port}/tests/fixtures/file-manager.html`);
  await page.getByRole('button',{name:'打开 M 空间',exact:true}).click();
  for(const label of ['主机文件','文件库','文件管理'])expect(await page.getByRole('button',{name:label,exact:true}).count()).toBe(0);
  for(const label of ['添加文件','文件中心'])await page.getByRole('button',{name:label,exact:true}).waitFor();
  await openMspaceCollections(page);
  const panel=page.getByRole('region',{name:'文件管理',exact:true});
  const owners=panel.getByLabel('按会话筛选 M 文件',{exact:true});
  await panel.getByRole('heading',{name:'各会话 M 文件',exact:true}).waitFor();
  await panel.getByRole('button',{name:'打开 另一会话.txt',exact:true}).waitFor();
  expect(await owners.locator('option').count()).toBe(3);
  expect(await owners.locator('option').nth(1).textContent()).toContain('当前会话');
  expect(await panel.getByRole('listitem').filter({hasText:'潮汐.txt'}).textContent()).toContain('当前会话');
  await mkdir('.local/test-artifacts/file-manager',{recursive:true});await page.screenshot({path:'.local/test-artifacts/file-manager/mobile-m-files.png'});
  expect(await panel.getByRole('listitem').filter({hasText:'另一会话.txt'}).textContent()).toContain('季报校订 · 海洋研究');
  const search=panel.getByLabel('搜索 M 文件',{exact:true});
  await search.fill('潮汐');await search.press('Enter');
  await expect.poll(()=>panel.getByRole('listitem').count()).toBe(1);
  expect(await owners.locator('option').count()).toBe(3);
  await owners.selectOption(other);
  await panel.getByText('没有找到匹配文件',{exact:true}).waitFor();
  await search.fill('');await search.press('Enter');
  await panel.getByRole('button',{name:'打开 另一会话.txt',exact:true}).click();
  await page.getByLabel('纯文本预览',{exact:true}).filter({hasText:'other notes'}).waitFor();
  expect((await docs.list(thread)).items.map(item=>item.id)).toEqual([document.id]);
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();
  expect(await panel.getByRole('button',{name:'打开 潮汐.txt',exact:true}).count()).toBe(0);
  await panel.getByRole('button',{name:'打开 另一会话.txt',exact:true}).click({button:'right'});
  const source=page.getByRole('dialog',{name:'另一会话.txt',exact:true});
  await source.getByText(/季报校订/).waitFor();
  if(otherDocument.sourcePath)expect(await source.textContent()).toContain(otherDocument.sourcePath);
  expect(await source.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await source.getByRole('button',{name:'关闭分类设置'}).click();
  await panel.getByRole('button',{name:'当前会话',exact:true}).click();
  await panel.getByRole('button',{name:'Safari 下载来源 · 1 项',exact:true}).waitFor();
  expect(await page.locator('.magic-space-actions').isVisible(),'manager must not stack the entire M toolbar over its own controls').toBe(false);
  const category=panel.getByRole('button',{name:'Safari 下载来源 · 1 项',exact:true});
  expect(await category.evaluate(el=>getComputedStyle(el).borderTopWidth),'category must remain visibly bounded without optional theme variables').toBe('1px');
  const geometry=await category.evaluate(el=>{const r=el.getBoundingClientRect(),panel=el.closest('.magic-space-panel')!.getBoundingClientRect();return {top:r.y-panel.y,height:r.height};});expect(geometry.top).toBeLessThan(260);expect(geometry.height).toBeLessThanOrEqual(104);
  expect(await panel.getByRole('button',{name:'当前会话',exact:true}).evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  await page.screenshot({path:'.local/test-artifacts/file-manager/mobile-categories.png'});
  expect(await panel.getByText('潮汐.txt',{exact:true}).count()).toBe(0);
  await panel.getByRole('button',{name:'Safari 下载来源 · 1 项',exact:true}).click();await panel.getByRole('button',{name:'打开 潮汐.txt',exact:true}).waitFor();
  const row=panel.getByRole('button',{name:'打开 潮汐.txt',exact:true});await row.dispatchEvent('pointerdown',{pointerType:'touch',pointerId:7,button:0,clientX:50,clientY:400});await page.getByRole('dialog',{name:'潮汐.txt',exact:true}).waitFor();await row.dispatchEvent('pointerup',{pointerType:'touch',pointerId:7});await page.getByRole('button',{name:'关闭分类设置',exact:true}).click();
  await panel.getByRole('button',{name:'返回分类',exact:true}).click();await panel.getByRole('button',{name:'管理常用',exact:true}).click();
  await page.getByRole('checkbox',{name:'WPS',exact:true}).uncheck();await page.getByRole('button',{name:'保存常用分类',exact:true}).click();await page.getByRole('dialog').waitFor({state:'hidden'});
  expect((await manager.settings()).pins).toEqual(['safari','nutstore']);
  await panel.getByRole('button',{name:'管理常用',exact:true}).click();
  await page.getByRole('checkbox',{name:'Safari',exact:true}).uncheck();
  await manager.updateSettings({...await manager.settings(),pins:['safari','wps']});
  const refreshed=page.waitForResponse(response=>response.url().includes('/manager?'));await page.evaluate(()=>window.dispatchEvent(new Event('fixture-documents-changed')));await refreshed;
  await page.waitForFunction(()=>!globalThis.document.querySelector('.file-manager[aria-busy="true"]'));
  await page.getByRole('button',{name:'保存常用分类',exact:true}).click();await page.getByRole('dialog').waitFor({state:'hidden'});
  expect((await manager.settings()).pins).toEqual(['safari','wps']);
  await panel.getByRole('button',{name:'新建分类',exact:true}).click();await page.getByLabel('分类名称',{exact:true}).fill('潮汐课题');await page.getByLabel('收录关键词',{exact:true}).fill('潮汐,tidal');await page.getByRole('button',{name:'保存分类',exact:true}).click();await page.getByRole('dialog').waitFor({state:'hidden'});
  await panel.getByRole('button',{name:'潮汐课题 1 项',exact:true}).click();await panel.getByRole('button',{name:'打开 潮汐.txt',exact:true}).waitFor();
  await panel.getByRole('button',{name:'更多操作 潮汐.txt',exact:true}).click();await page.getByRole('button',{name:'从此分类排除',exact:true}).click();await panel.getByText('此分类暂时没有匹配文件',{exact:true}).waitFor();
  const settings=await manager.settings();expect(settings.collections[0].excluded).toHaveLength(1);
  await panel.getByRole('button',{name:'返回分类',exact:true}).click();await panel.getByLabel('归类方式',{exact:true}).selectOption('all');await panel.getByRole('button',{name:'打开 潮汐.txt',exact:true}).waitFor();
  await panel.getByRole('button',{name:'更多操作 潮汐.txt',exact:true}).click();await page.getByRole('button',{name:'收录到 潮汐课题',exact:true}).click();
  await page.waitForFunction(()=>!globalThis.document.querySelector('.file-manager[aria-busy="true"]'));
  expect((await manager.settings()).collections[0].excluded).toEqual([]);expect((await manager.settings()).collections[0].included).toHaveLength(1);
  await panel.getByRole('button',{name:'打开 潮汐.txt',exact:true}).click();await page.getByLabel('纯文本预览',{exact:true}).filter({hasText:'research notes'}).waitFor();expect((await docs.library())).toHaveLength(2);await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();
  for(const width of [320,390,1000]){await page.setViewportSize({width,height:844});expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);await panel.getByRole('button',{name:'新建分类',exact:true}).click();const modal=page.getByRole('dialog');expect(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);await page.getByRole('button',{name:'关闭分类设置',exact:true}).click();}
  await panel.getByRole('button',{name:'全部会话',exact:true}).click();await panel.getByRole('button',{name:'打开 另一会话.txt',exact:true}).click();await page.getByLabel('纯文本预览',{exact:true}).filter({hasText:'other notes'}).waitFor();expect((await docs.list(thread)).items).toHaveLength(1);await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();
  // Shared grouping survives windows, devices and reload without replacing a draft form.
  const second=await page.context().newPage();await second.goto(page.url()+'?session='+other);await second.getByRole('button',{name:'打开 M 空间',exact:true}).click();if(!await second.getByRole('region',{name:'文件管理',exact:true}).count())await openMspaceCollections(second);await second.getByRole('button',{name:'当前会话',exact:true}).click();await expect.poll(()=>second.getByLabel('归类方式',{exact:true}).inputValue()).toBe('all');
  await panel.getByRole('button',{name:'新建分类',exact:true}).click();await page.getByLabel('分类名称',{exact:true}).fill('尚未保存的表单');
  await second.getByLabel('归类方式',{exact:true}).selectOption('types');await expect.poll(()=>panel.getByLabel('归类方式',{exact:true}).inputValue()).toBe('types');expect(await page.getByLabel('分类名称',{exact:true}).inputValue()).toBe('尚未保存的表单');await page.getByRole('button',{name:'关闭分类设置',exact:true}).click();
  await second.reload();await second.getByRole('button',{name:'打开 M 空间',exact:true}).click();if(!await second.getByRole('region',{name:'文件管理',exact:true}).count())await openMspaceCollections(second);await second.getByRole('button',{name:'当前会话',exact:true}).click();await expect.poll(()=>second.getByLabel('归类方式',{exact:true}).inputValue()).toBe('types');await second.close();
  const device=await browser.newContext();const otherDevice=await device.newPage();await otherDevice.goto(page.url());await otherDevice.getByRole('button',{name:'打开 M 空间',exact:true}).click();if(!await otherDevice.getByRole('region',{name:'文件管理',exact:true}).count())await openMspaceCollections(otherDevice);await otherDevice.getByRole('button',{name:'当前会话',exact:true}).click();await expect.poll(()=>otherDevice.getByLabel('归类方式',{exact:true}).inputValue()).toBe('types');await device.close();
  await panel.getByRole('button',{name:'返回文件中心',exact:true}).click();await page.getByRole('button',{name:'返回 M 空间',exact:true}).click();await page.getByRole('button',{name:'关闭 Magic Space',exact:true}).click();expect(errors).toEqual([]);
 }finally{await browser.close();await server.close();api.closeAllConnections();await new Promise<void>(done=>api.close(()=>done()));await rm(dir,{recursive:true,force:true});}
},45000);

for(const [name,engine] of [['Chrome',chromium],['WebKit',webkit]] as const)it.skipIf(name==='WebKit'&&!existsSync(webkit.executablePath()))(`${name}: explains an empty session, switches to indexed files and preserves compact controls in legacy themes`,async()=>{
 const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222',dir=await mkdtemp(join(tmpdir(),'manager-empty-')),docs=new UwDocuments({directory:join(dir,'documents')});
 await docs.openBytes(other,Buffer.from('retained'),'report.txt');const manager=new FileManager(docs);
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await engine.launch({headless:true,...(name==='Chrome'?{channel:'chrome'}:{})});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(5000);const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',async route=>{const url=new URL(route.request().url()),body=url.pathname.endsWith('/manager')?await manager.catalog(thread,Object.fromEntries(url.searchParams)):{items:[]};return route.fulfill({contentType:'application/json',body:JSON.stringify(body)});});
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as any).port}/tests/fixtures/file-manager.html`);await page.getByRole('button',{name:'打开 M 空间',exact:true}).click();await openMspaceCollections(page);const panel=page.getByRole('region',{name:'文件管理',exact:true});
  await panel.getByRole('button',{name:'打开 report.txt',exact:true}).waitFor();
  for(const width of [320,390,820]){await page.setViewportSize({width,height:600});expect(await panel.evaluate(el=>[el,...el.querySelectorAll('.file-manager-content,.file-manager-controls nav')].every(node=>node.scrollWidth<=node.clientWidth+1))).toBe(true);}
  await page.setViewportSize({width:390,height:844});
  await panel.getByRole('button',{name:'当前会话',exact:true}).click();
  await panel.getByText('当前会话还没有收录文件。',{exact:true}).waitFor();
  await page.screenshot({path:`.local/test-artifacts/file-manager/${name}-empty-session.png`});
  await panel.getByRole('button',{name:'查看全部会话文件',exact:true}).click();await panel.getByRole('button',{name:'WPS 可打开格式 · 1 项',exact:true}).waitFor();
  for(const width of [320,390,820]){await page.setViewportSize({width,height:600});expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);const close=panel.getByRole('button',{name:'关闭文件管理',exact:true});expect(await close.evaluate(el=>{const r=el.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&el.contains(globalThis.document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);}
  await page.evaluate(()=>{for(const name of ['surface','text','border','accent','soft','muted'])globalThis.document.querySelector<HTMLElement>('.file-manager')!.style.setProperty('--theme-'+name,'initial');for(const [key,value] of Object.entries({paper:'#18231f',white:'#202d26',ink:'#e6ede9',line:'#405348',accent:'#a0d1bc','accent-soft':'#2d4338',muted:'#afc1b4'}))globalThis.document.documentElement.style.setProperty('--'+key,value);});
  for(const label of ['归类方式','其他应用'])expect(await panel.getByLabel(label,{exact:true}).evaluate(el=>el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(40);
  await expect.poll(async()=>panel.getByRole('button',{name:'WPS 可打开格式 · 1 项',exact:true}).evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(32, 45, 38)');
  await panel.getByRole('button',{name:'关闭文件管理',exact:true}).click();expect(await page.getByRole('region',{name:'Magic Space 文件空间',exact:true}).count()).toBe(0);expect(errors).toEqual([]);
 }finally{await browser.close();await server.close();await rm(dir,{recursive:true,force:true});}
},45000);

it('replaces paginated results after an exclusion instead of retaining the old first page',async()=>{
 const thread='11111111-1111-4111-8111-111111111111',dir=await mkdtemp(join(tmpdir(),'manager-pages-')),docs=new UwDocuments({directory:join(dir,'documents')});
 for(let i=0;i<61;i++)await docs.openBytes(thread,Buffer.from('note '+i),`Note-${i}.txt`);
 const manager=new FileManager(docs,undefined,{settingsPath:join(dir,'manager.json')}),id=randomUUID();await manager.updateSettings({...await manager.settings(),collections:[{id,name:'笔记',mode:'rules',keywords:['Note'],directory:'',app:'',type:'all',included:[],excluded:[]}]});
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await chromium.launch({headless:true,channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);
  await page.route('**/api/**',async route=>{const url=new URL(route.request().url());let body:unknown={items:[]};if(url.pathname.endsWith('/manager'))body=await manager.catalog(thread,Object.fromEntries(url.searchParams));else if(url.pathname.endsWith('/manager/settings'))body=await manager.updateSettings(route.request().postDataJSON());return route.fulfill({contentType:'application/json',body:JSON.stringify(body)});});
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as any).port}/tests/fixtures/file-manager.html`);await page.getByRole('button',{name:'打开 M 空间',exact:true}).click();await openMspaceCollections(page);
  const panel=page.getByRole('region',{name:'文件管理',exact:true});await panel.getByRole('button',{name:'当前会话',exact:true}).click();await panel.getByRole('button',{name:'笔记 61 项',exact:true}).click();await panel.getByRole('button',{name:'加载更多',exact:true}).click();await page.waitForFunction(()=>globalThis.document.querySelectorAll('.file-manager-row').length===61);
  await panel.getByRole('button',{name:'更多操作 Note-60.txt',exact:true}).click();await page.getByRole('button',{name:'从此分类排除',exact:true}).click();await page.waitForFunction(()=>!globalThis.document.querySelector('.file-manager[aria-busy="true"]'));
  // The settings acknowledgement can settle before the refreshed catalog.
  await expect.poll(()=>panel.getByRole('button',{name:'打开 Note-60.txt',exact:true}).count()).toBe(0);
  await expect.poll(()=>panel.locator('.file-manager-row').count()).toBe(60);
 }finally{await browser.close();await server.close();await rm(dir,{recursive:true,force:true});}
},45000);
