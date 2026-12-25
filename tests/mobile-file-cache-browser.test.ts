import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import sharp from 'sharp';
const engines=[{name:'Chrome',launch:()=>chromium.launch({channel:'chrome',headless:true})},{name:'WebKit',launch:()=>webkit.launch({headless:true})}];

it.each(engines.flatMap(engine=>['suspend','cross-tab'].map(scenario=>({...engine,scenario}))))('fences preview lifetime: $scenario [$name]',async({launch,scenario})=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await launch();let release:(()=>void)|undefined;
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),page=await context.newPage();page.setDefaultTimeout(4000);page.setDefaultNavigationTimeout(30000);
  const thread='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',base=`/api/uw/codex/sessions/${thread}/documents`;
  let hold=false,reads=0;
  await context.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname,json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
   if(path===base+'/resolve'){
    if(hold){await new Promise<void>(resolve=>{release=resolve;});return json({error:'Host offline'},503);}return json({document:null});
   }
   if(path===base+'/preview')return json({id,threadId:thread,name:'SKILL.md',kind:'file',textKind:'md',pageCount:0,revision:0,sourcePath:'',sourceKey:'preview',latestSourceId:id,downloadUrl:`${base}/previews/${id}/download?revision=0`,marks:[],comments:[]});
   if(path===`${base}/previews/${id}/text`){reads++;return json({threadId:thread,documentId:id,kind:'md',revision:0,text:'# 私有快照',encoding:'UTF-8'});}return json({},404);
  });
  const url=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-file-preview.html?text-preview=md&receipt-check=1`;
  await page.goto(url,{waitUntil:'domcontentloaded'});await page.getByRole('button',{name:'阅读 SKILL.md',exact:true}).click();await page.getByLabel('Markdown 预览').waitFor();
  if(scenario==='suspend'){await page.evaluate(()=>{window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));(window as any).suspendPreviewAccess();window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));});
  await page.getByLabel('Markdown 预览').waitFor();expect(await page.getByLabel('Markdown 预览').innerText()).toContain('私有快照');expect(reads).toBe(1);return;}
  const other=await context.newPage();await other.goto(url);
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();hold=true;await page.getByRole('button',{name:'阅读 SKILL.md',exact:true}).click();
  await expect.poll(()=>!!release).toBe(true);await page.getByLabel('Markdown 预览').waitFor();
  await other.evaluate(()=>(window as any).clearPreviewCache());release!();release=undefined;
  await expect.poll(()=>page.getByLabel('Markdown 预览').count()).toBe(0);await page.getByRole('button',{name:'重新打开预览',exact:true}).waitFor();
  expect(await page.getByRole('button',{name:'加入 Magic Space',exact:true}).count()).toBe(0);
 }finally{release?.();await browser.close();await server.close();}
},30000);

it.each(engines)('shows the phone file cache allowance and clears only the current computer without unpairing or deleting drafts [$name]',async({launch})=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await launch();
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(5000);
  page.setDefaultNavigationTimeout(30000);
  await page.route('**/api/mobile/access',route=>route.fulfill({contentType:'application/json',body:JSON.stringify({mode:'public',paired:true,enabled:true})}));
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/file-cache-settings.html`);
  const settings=page.getByRole('region',{name:'文件缓存',exact:true});await settings.waitFor();
  await expect.poll(()=>settings.innerText()).toContain('3 KB / 2.0 GB');expect(await settings.innerText()).toContain('当前电脑：1 KB');
  await settings.getByRole('button',{name:'清理当前电脑缓存',exact:true}).click();await settings.getByText('已清理当前电脑的读取缓存。',{exact:true}).waitFor();
  expect(await settings.innerText()).toContain('2 KB / 2.0 GB');expect(await settings.innerText()).toContain('当前电脑：0 B');
  expect(await page.evaluate(()=>(window as any).fileCacheFixture.getToken())).toBe('test-pairing-token');
  expect(await page.evaluate(()=>localStorage.getItem('file-cache-test-draft'))).toBe('keep draft');expect(await page.evaluate(()=>(window as any).fileCacheFixture.other())).toBe(2048);
  expect(await page.getByRole('button',{name:'断开此设备的配对',exact:true}).isVisible()).toBe(true);
  for(const width of [320,390,768]){await page.setViewportSize({width,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);}
 }finally{await browser.close();await server.close();}
},30000);

it.each(engines)('reopens persisted phone previews before revalidation, updates changed files and removes denied snapshots [$name]',async({launch})=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 const browser=await launch();
 let release:(()=>void)|undefined;
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),page=await context.newPage();page.setDefaultTimeout(5000);
  page.setDefaultNavigationTimeout(30000);
  const thread='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',base=`/api/uw/codex/sessions/${thread}/documents`;
  let revision=0,mode:'ok'|'hold'|'offline'|'denied'='ok',reads=0,previews=0;
  await context.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname,json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
   if(path===base+'/resolve'){
    if(mode==='hold')await new Promise<void>(resolve=>{release=resolve;});
    if(mode==='offline')return json({error:'Host offline'},503);
    if(mode==='denied')return json({error:'File removed'},404);
    return json({document:null});
   }
   if(path===base+'/preview'){previews++;return json({id,threadId:thread,name:'SKILL.md',kind:'file',textKind:'md',pageCount:0,revision,sourcePath:'',sourceKey:'preview',latestSourceId:id,downloadUrl:`${base}/previews/${id}/download?revision=${revision}`,marks:[],comments:[]});}
   if(path===`${base}/previews/${id}/text`){reads++;return json({threadId:thread,documentId:id,kind:'md',revision,text:revision?'# 新版内容':'# 已缓存的内容',encoding:'UTF-8'});}
   return json({error:'Unexpected request'},404);
  });
  const url=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-file-preview.html?text-preview=md&receipt-check=1`;
  await page.goto(url);const open=()=>page.getByRole('button',{name:'阅读 SKILL.md',exact:true}).click();
  await open();await page.getByLabel('Markdown 预览').waitFor();expect(await page.getByLabel('Markdown 预览').innerText()).toContain('已缓存的内容');expect(reads).toBe(1);
  // Destroy all page memory. The same browser storage must supply the snapshot.
  mode='hold';await page.reload();await open();await expect.poll(()=>!!release).toBe(true);
  await page.getByLabel('Markdown 预览').waitFor();expect(await page.getByLabel('Markdown 预览').innerText()).toContain('已缓存的内容');
  expect(await page.getByRole('button',{name:'加入 Magic Space',exact:true}).isDisabled()).toBe(true);expect(reads).toBe(1);expect(previews).toBe(1);
  revision=1;mode='ok';release!();release=undefined;
  await expect.poll(()=>page.getByLabel('Markdown 预览').innerText()).toContain('新版内容');expect(reads).toBe(2);
  await expect.poll(()=>page.getByRole('button',{name:'加入 Magic Space',exact:true}).isEnabled()).toBe(true);
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();mode='offline';await open();
  await page.getByText('缓存版本',{exact:true}).waitFor();
  expect(await page.getByRole('button',{name:'刷新文件',exact:true}).isEnabled()).toBe(true);
  expect(await page.getByRole('button',{name:'加入 Magic Space',exact:true}).isDisabled()).toBe(true);
  expect(await page.getByLabel('Markdown 预览').innerText()).toContain('新版内容');expect(reads).toBe(2);
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();mode='denied';await open();
  await page.getByRole('alert').waitFor();expect(await page.getByLabel('Markdown 预览').count()).toBe(0);expect(await page.getByRole('button',{name:'加入 Magic Space',exact:true}).count()).toBe(0);
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();mode='ok';await open();await page.getByLabel('Markdown 预览').waitFor();
  await page.evaluate(()=>(window as any).revokePreviewAccess());await page.getByText('文件访问权限已变更，请重新连接后打开。',{exact:true}).waitFor();expect(await page.getByLabel('Markdown 预览').count()).toBe(0);
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));expect(await page.getByLabel('Markdown 预览').count()).toBe(0);
 }finally{release?.();await browser.close();await server.close();}
},45000);

it.each(engines)('restores phone image bytes after closing a page without a second body download [$name]',async({launch})=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await launch();
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),image=await sharp({create:{width:160,height:100,channels:3,background:'#4572c4'}}).png().toBuffer();let reads=0;
  await context.route('**/api/session-images/fixture',route=>{reads++;return route.fulfill({contentType:'image/png',body:image});});
  const url=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/session-file-preview.html?mobile-media=1`;
  for(let i=0;i<2;i++){
   const page=await context.newPage();await page.goto(url);const picture=page.getByRole('img',{name:'示例图片',exact:true});
   await expect.poll(()=>picture.evaluate((img:HTMLImageElement)=>img.naturalWidth),{timeout:10000}).toBe(160);
   expect(await picture.getAttribute('src')).toMatch(/^blob:/);expect(reads).toBe(1);await page.close();
  }
 }finally{await browser.close();await server.close();}
},30000);
