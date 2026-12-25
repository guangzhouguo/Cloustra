import {beforeAll,afterAll,expect,it} from 'vitest';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer as httpServer,type Server} from 'node:http';
import express from 'express';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Page} from 'playwright-core';
import {UwDocuments} from '../src/server/uw/documents';
import {SessionFileStore} from '../src/server/uw/session-files';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
import officePackage from '../src/client/application-center/packages/onlyoffice.cloustra-plugin.json';
const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222',project='33333333-3333-4333-8333-333333333333';
let home:string,documents:UwDocuments,files:SessionFileStore,api:Server,vite:ViteDevServer,browser:Browser,origin:string,loseFirst=false;const creations:Array<{requestId:string;name:string;text:string;thread:string}>=[];
beforeAll(async()=>{
 home=await mkdtemp(join(tmpdir(),'application-center-'));files=new SessionFileStore({dataDir:home,assertThread:()=>{},readContext:async id=>({sessionId:id,cwd:home,projectRoots:[]})});documents=new UwDocuments({directory:join(home,'docs'),python:'/missing-python',sessionFiles:files});
 const app=express();app.use(express.json({limit:'1mb'}));
 app.get('/api/bootstrap',(_req,res)=>res.json({csrfToken:'fixture',settings:{model:'deepseek-v4-flash',baseUrl:'https://api.deepseek.com/anthropic',credentialConfigured:false,runtime:'fixture'},system:{hostname:'Fixture Mac',platform:'darwin',architecture:'arm64',uptimeSeconds:100,cpuCount:8,loadAverage:[0],totalMemory:1024,freeMemory:512,appRoot:'/fixture',observedAt:''},adapters:[],messages:[],tasks:[]}));
 app.get('/api/mobile/access',(_req,res)=>res.json({mode:'local',paired:true,enabled:true}));
 app.get('/api/host/capabilities',(_req,res)=>res.json({observedAt:'',checking:false,archivedConnections:0,features:[{id:'documents',name:'文档',state:'available',detail:'fixture'}]}));
 app.get('/api/workspace/directory',(_req,res)=>res.json({projects:[{id:project,name:'项目',roots:[],nativeProjectId:null}],sessions:[thread,other].map((id,index)=>({id,projectId:project,nativeThreadId:id,title:index?'项目 B':'项目 A',cwd:'',updatedAt:'',archived:false,agent:'codex',collaboration:'execute_reply',summary:null})),observedAt:'',sync:{available:true,note:''}}));
 app.post('/api/uw/codex/sessions/:threadId/documents/text/create',async(req,res,next)=>{try{creations.push({...req.body,thread:req.params.threadId});const doc=await documents.createText(req.params.threadId,req.body);if(loseFirst){loseFirst=false;res.destroy();return;}res.json(doc);}catch(error){next(error);}});
 app.use('/api/uw',uwDocumentRoutes({documents}));app.use('/api',(_req,res)=>res.json({csrfToken:'fixture',computers:[],devices:[]}));
 app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));
 api=httpServer(app);await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));
 vite=await createServer({cacheDir:join(home,'vite'),server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':`http://127.0.0.1:${(api.address() as {port:number}).port}`}},logLevel:'silent'});await vite.listen();origin=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}`;
 browser=await chromium.launch({channel:'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();await vite?.close();api?.closeAllConnections();if(api)await new Promise<void>(done=>api.close(()=>done()));await documents?.close();files?.close();await rm(home,{force:true,recursive:true});},30000);
async function open(width=1320){const page=await browser.newPage({viewport:{width,height:844},hasTouch:width<1025,isMobile:width<800});page.setDefaultTimeout(8000);await page.addInitScript(()=>localStorage.setItem('mac-butler.interface-theme','guo'));await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&home=1');await page.getByRole('button',{name:'稍后设置',exact:true}).click();return page;}

async function openApplications(page:Page){await page.getByRole('button',{name:'打开云舱城镇',exact:true}).click();await page.getByRole('button',{name:'打开应用中心',exact:true}).click();}

// Profiles that saved the old card layout now use the same file picker as the other themes.
async function openScriptFiles(page:Page) {
 const center=page.getByRole('main',{name:'应用中心',exact:true});
 await center.getByLabel('搜索应用',{exact:true}).clear();
 const recent=center.getByRole('group',{name:'浏览内容'}).getByRole('button',{name:'最近文件'});
 if(await recent.isVisible())await recent.click();
 await center.getByText('更多文件操作',{exact:true}).click();
 await center.getByRole('button',{name:'浏览会话文件',exact:true}).click();
 const picker=page.getByRole('region',{name:'应用文件选择',exact:true});
 await picker.getByRole('combobox',{name:'应用',exact:true}).selectOption({label:'迷你脚本编辑器'});
}

it('discovers usable applications on desktop and mobile without requiring model credentials',async()=>{
 const page=await open();try{
  await openApplications(page);
  const center=page.getByRole('main',{name:'应用中心',exact:true});await center.waitFor();
  for(const name of ['Word 文档','PS 图片编辑','迷你脚本编辑器','浏览器','PDF 阅读与批注','文件管理'])expect(await center.getByRole('heading',{name,exact:true}).count()).toBe(1);
  await mkdir('.local/application-center',{recursive:true});await page.screenshot({path:'.local/application-center/desktop-center.png',fullPage:true});
  await center.getByLabel('搜索应用',{exact:true}).fill('Python');expect(await center.getByRole('article').count()).toBe(1);await openScriptFiles(page);
  const picker=page.getByRole('region',{name:'应用文件选择',exact:true});await picker.waitFor();expect(await picker.getByRole('button',{name:'新建文本或脚本',exact:true}).isDisabled()).toBe(true);
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await mkdir('.local/application-center',{recursive:true});await page.screenshot({path:'.local/application-center/phone-center.png',fullPage:true});
  await page.setViewportSize({width:820,height:1180});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:'.local/application-center/tablet-center.png',fullPage:true});
 }finally{await page.close();}
},30000);

it('retains a new empty Python draft owner and recovers a lost first-save response without duplicating it',async()=>{
 creations.length=0;const page=await open(390);try{
  await page.locator('.workflow-controls').getByRole('button',{name:'应用中心',exact:true}).click();await openScriptFiles(page);
  const picker=page.getByRole('region',{name:'应用文件选择',exact:true});await picker.getByRole('combobox',{name:'文件所属会话',exact:true}).selectOption(thread);await picker.getByRole('button',{name:'新建文本或脚本',exact:true}).click();
  const draft=page.getByRole('dialog',{name:'新建文本与脚本',exact:true});await draft.waitFor();await draft.getByLabel('文件名',{exact:true}).fill('empty.py');
  await picker.getByRole('combobox',{name:'文件所属会话',exact:true}).selectOption(other);loseFirst=true;
  await draft.getByRole('button',{name:'保存到 M 空间',exact:true}).click();await draft.getByRole('alert').waitFor();expect(creations).toHaveLength(1);expect((await documents.list(thread)).items).toHaveLength(1);expect((await documents.list(other)).items).toHaveLength(0);
  expect(await draft.getByLabel('文件名',{exact:true}).inputValue()).toBe('empty.py');await draft.getByRole('button',{name:'核对同一次保存',exact:true}).click();
  await expect.poll(()=>page.getByRole('dialog',{name:'新建文本与脚本',exact:true}).count()).toBe(0);expect(creations).toHaveLength(2);expect(creations[1]).toEqual(creations[0]);expect((await documents.list(thread)).items).toHaveLength(1);
  await page.getByRole('region',{name:'脚本编辑器',exact:true}).waitFor();expect((await documents.list(thread)).items[0].name).toBe('empty.py');
 }finally{await page.close();}
},45000);

it('keeps unsaved new-file contents on close and blocks invalid names without a write',async()=>{
 const count=creations.length,page=await open(390);try{
  await page.locator('.workflow-controls').getByRole('button',{name:'应用中心',exact:true}).click();await openScriptFiles(page);
  const picker=page.getByRole('region',{name:'应用文件选择',exact:true});await picker.getByRole('combobox',{name:'文件所属会话',exact:true}).selectOption(thread);await picker.getByRole('button',{name:'新建文本或脚本',exact:true}).click();
  const draft=page.getByRole('dialog',{name:'新建文本与脚本',exact:true});await draft.getByLabel('文件名',{exact:true}).fill('../bad.py');await draft.locator('.cm-content').fill('print("中文草稿")');
  await draft.getByRole('button',{name:'保存到 M 空间',exact:true}).click();await draft.getByRole('alert').waitFor();expect(creations).toHaveLength(count);
  await draft.getByRole('button',{name:'关闭新建编辑器',exact:true}).click();await draft.getByRole('button',{name:'继续编辑',exact:true}).click();expect(await draft.locator('.cm-content').innerText()).toContain('中文草稿');
 }finally{await page.close();}
},30000);

it('opens the actual existing browser workspace and preserves the application-center return path',async()=>{
 const page=await open();try{
  await openApplications(page);await page.getByRole('button',{name:'打开浏览器',exact:true}).click();
  await page.locator('.workspace-host:not([hidden])').getByRole('navigation',{name:'浏览模式',exact:true}).waitFor();expect(new URL(page.url()).searchParams.get('app')).toBe('butler');
  await openApplications(page);await page.getByRole('main',{name:'应用中心',exact:true}).waitFor();
 }finally{await page.close();}
},30000);

it('retains directory failure feedback when choosing a tool and never enables a fallback session write',async()=>{
 const page=await open();try{
  await openApplications(page);
  await openScriptFiles(page);
  const picker=page.getByRole('region',{name:'应用文件选择',exact:true});
  await picker.getByRole('combobox',{name:'文件所属会话'}).selectOption(thread);
  const create=picker.getByRole('button',{name:'新建文本或脚本',exact:true});
  expect(await create.isEnabled()).toBe(true);
  // The app shell has already loaded the shared directory. Fail its next real read.
  await page.route('**/api/workspace/directory?*',route=>route.fulfill({status:503,json:{error:'目录暂不可用'}}));
  await picker.getByRole('button',{name:'重新读取',exact:true}).click();
  await picker.getByRole('alert').filter({hasText:'无法读取会话'}).waitFor();
  expect(await create.isDisabled()).toBe(true);
 }finally{await page.close();}
},30000);

it('confirms a collision-renamed Session file after a lost response and refreshes the picker',async()=>{
 const first=await documents.createText(thread,{requestId:'88888888-8888-4888-8888-888888888888',name:'collision.py',text:'original'}),before=(await documents.download(thread,first.id)).bytes;
 const page=await open();try{
  await openApplications(page);await openScriptFiles(page);
  const picker=page.getByRole('region',{name:'应用文件选择',exact:true});await picker.getByRole('combobox',{name:'文件所属会话',exact:true}).selectOption(thread);await picker.getByRole('button',{name:'新建文本或脚本',exact:true}).click();
  const draft=page.getByRole('dialog',{name:'新建文本与脚本',exact:true});await draft.getByLabel('文件名',{exact:true}).fill('collision.py');await draft.locator('.cm-content').fill('second');loseFirst=true;
  await draft.getByRole('button',{name:'保存到 M 空间',exact:true}).click();await draft.getByRole('alert').waitFor();await draft.getByRole('button',{name:'核对同一次保存',exact:true}).click();
  await expect.poll(()=>page.getByRole('dialog',{name:'新建文本与脚本',exact:true}).count()).toBe(0);await page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true}).waitFor();
  expect((await documents.download(thread,first.id)).bytes).toEqual(before);const renamed=(await documents.list(thread)).items.find(doc=>doc.name==='collision (2).py')!;expect(renamed).toBeDefined();expect((await documents.textContent(thread,renamed.id)).text).toBe('second');
  await page.getByRole('button',{name:'关闭 collision (2).py',exact:true}).click();await picker.getByText('collision (2).py',{exact:true}).waitFor();
 }finally{await page.close();}
},45000);

it('opens standalone meetings from both the town menu and searchable application center',async()=>{
 const target='https://accounts.example/social/conferences/';
 for(const entry of ['town','center']){
  const page=await open(entry==='town'?390:1320);
  try{
   await page.route('**/api/account-portal',r=>r.fulfill({json:{origin:'https://accounts.example'}}));
   await page.route(target,r=>r.fulfill({contentType:'text/html',body:'<h1>Conference entry fixture</h1>'}));
   if(entry==='center'){
    await openApplications(page);
    await page.getByLabel('搜索应用',{exact:true}).fill('会议号');
    await page.getByRole('button',{name:'打开云舱会议',exact:true}).click();
   }else{
    await page.locator('.workflow-controls').getByRole('button',{name:'我的城镇',exact:true}).click();
    await page.getByRole('button',{name:'切换工作区',exact:true}).click();
    await page.getByRole('dialog',{name:'切换工作区',exact:true}).getByRole('button',{name:'打开云舱会议'}).click();
   }
   await page.waitForURL(target);
  }finally{await page.close();}
 }
},30000);

async function openMarket(width:number,theme='classic'){
 const phone=width<800,page=await browser.newPage({viewport:{width,height:844},hasTouch:phone,isMobile:phone});
 page.setDefaultTimeout(10000);
 await page.addInitScript(theme=>localStorage.setItem('mac-butler.interface-theme',theme),theme);
 if(!phone)await page.addInitScript(()=>localStorage.setItem('cloustra:web-layout','desktop'));
 await page.goto(origin+(phone?'/?workspaceTab=discover':'/?applications=1'));
 if(phone)await page.getByRole('button',{name:'应用中心',exact:true}).click();
 else await page.getByRole('button',{name:'关闭就绪中心',exact:true}).click();
 await page.getByRole('main',{name:'应用中心',exact:true}).waitFor();
 return page;
}

it.each([320,1440])('shows every category match once and keeps keyboard focus on the same pin at %i px',async width=>{
 const page=await openMarket(width,width===320?'classic':'navigator');
 try{
  const center=page.getByRole('main',{name:'应用中心',exact:true});
  const pins=center.getByRole('region',{name:'已固定',exact:true});
  const category=(name:string)=>center.getByRole('group',{name:'应用分类'}).getByRole('button',{name,exact:true}).click();
  const ids=()=>center.getByRole('article').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-tool')));
  const toggle=async(name:string,pinned:boolean)=>{
   const pin=center.getByRole('button',{name:name+'，固定到应用中心',exact:true});
   await pin.press('Enter');
   await expect.poll(()=>pin.getAttribute('aria-pressed')).toBe(String(pinned));
   await expect.poll(()=>pin.evaluate(el=>document.activeElement===el)).toBe(true);
  };
  expect(await pins.getByRole('article').count()).toBe(3);
  const all=await ids();expect(new Set(all).size).toBe(all.length);
  const office=['word','excel','pdf','spaces'];
  await category('办公');
  expect(await pins.count()).toBe(0);expect(await ids()).toEqual(office);
  await toggle('Word 文档',false);await toggle('网页空间',true);
  expect(await ids()).toEqual(office);
  const search=center.getByLabel('搜索应用',{exact:true});
  await search.fill('网页空间');expect(await ids()).toEqual(['spaces']);
  await search.fill('');expect(await ids()).toEqual(office);
  await category('个人');const personal=await ids();
  await toggle('我的收藏',true);expect(await ids()).toEqual(personal);
  await category('全部');
  expect(await pins.getByRole('article').count()).toBe(4);
  await toggle('Word 文档',true);await toggle('我的收藏',false);
  expect((await ids()).sort()).toEqual(all.sort());
  expect(await center.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 }finally{await page.close();}
},30000);

it.each([['classic',320],['classic',1220],['guo',1220]] as const)('offers a single image editor with independent pin locations in %s at %i px',async(theme,width)=>{
 const page=await openMarket(width,theme);
 try{
  const center=page.getByRole('main',{name:'应用中心',exact:true});
  const search=center.getByLabel('搜索应用',{exact:true});
  await search.fill('图片编辑');
  expect(await center.getByRole('button',{name:'打开PS 图片编辑',exact:true}).count()).toBe(1);
  expect(await center.getByRole('button',{name:'图片编辑',exact:true}).count()).toBe(0);
  expect(await center.getByText('工作工具',{exact:true}).count()).toBe(0);
  const pin=center.getByRole('button',{name:'PS 图片编辑，选择固定位置',exact:true});
  await pin.press('Enter');
  const placement=page.getByRole('dialog',{name:'图片编辑的固定位置'});
  const app=placement.getByRole('checkbox',{name:'应用中心',exact:true});
  const workspace=placement.getByRole('checkbox',{name:'工作区菜单',exact:true});
  await workspace.check();
  expect(await placement.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().right<=innerWidth)).toBe(true);
  expect(await app.isChecked()).toBe(false);
  await page.keyboard.press('Escape');
  await search.fill('');
  await pin.click();
  expect(await workspace.isChecked()).toBe(true);
  await app.click();
  await expect.poll(()=>app.isChecked()).toBe(true);
  await workspace.uncheck();
  expect(await app.isChecked()).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(()=>pin.evaluate(el=>document.activeElement===el)).toBe(true);
  expect(await center.locator('[data-tool=paint]').count()).toBe(1);
  if(theme==='classic')expect(await center.locator('.market-pin[data-tool=paint]').count()).toBe(1);
  await search.fill('Codex Server');
  expect(await center.getByRole('button',{name:'固定到工作区菜单 Codex Server',exact:true}).count()).toBe(1);
 }finally{await page.close();}
},30000);

it('restores a disabled built-in without losing legacy pins after upgrading the original card layout',async()=>{
 const page=await open();
 try{
  await page.evaluate(()=>{
   localStorage.setItem('mac-butler.market-pins',JSON.stringify(['collections','word']));
   localStorage.setItem('application-center:disabled:v1',JSON.stringify(['word']));
  });
  await openApplications(page);
  const center=page.getByRole('main',{name:'应用中心',exact:true});
  await center.getByRole('button',{name:'恢复Word 文档',exact:true}).click();
  await center.getByRole('button',{name:'Word 文档，固定到应用中心',pressed:true}).waitFor();
  const pin=center.getByRole('button',{name:'我的收藏，固定到应用中心',exact:true});
  expect(await pin.getAttribute('aria-pressed')).toBe('true');
  await pin.press('Space');
  await expect.poll(()=>pin.getAttribute('aria-pressed')).toBe('false');
  await expect.poll(()=>pin.evaluate(el=>document.activeElement===el)).toBe(true);
  expect(await page.evaluate(()=>localStorage.getItem('application-center:favorites:v1'))).toBe('["word"]');
 }finally{await page.close();}
},30000);

it('removes the unconfigured editor from the catalog, pins, package tools and help',async()=>{
 const page=await openMarket(390);
 try{
  await page.route('**/api/onlyoffice/status',route=>route.fulfill({json:{configured:false,available:false}}));
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  expect(await page.locator('[data-tool="onlyoffice"]').count()).toBe(0);
  await page.getByRole('button',{name:'管理应用',exact:true}).click();
  await page.getByText('应用与主机信息',{exact:true}).click();
  await page.getByText('使用说明与能力范围',{exact:true}).click();
  expect(await page.getByRole('main',{name:'管理应用'}).textContent()).not.toContain('ONLYOFFICE');
 }finally{await page.close();}
},30000);

it('distinguishes restoring built-in tools from reinstalling ONLYOFFICE on a phone',async()=>{
 const page=await openMarket(390);
 try{
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('管理应用').click();
  const manager=page.getByRole('main',{name:'管理应用',exact:true});
  await manager.waitFor();expect(await button('返回应用中心').count()).toBe(1);
  await button('停用 Word 文档').click();
  const disable=page.getByRole('dialog',{name:'停用Word 文档？'});
  expect(await disable.innerText()).toContain('固定设置会保留');
  await disable.getByRole('button',{name:'停用',exact:true}).click();
  await button('未启用').click();
  await button('恢复 Word 文档').click();
  await button('已固定').click();
  await manager.getByRole('button',{name:'Word 文档，固定到应用中心',pressed:true}).waitFor();
  await button('全部').click();
  await page.route('**/api/onlyoffice/status',route=>route.fulfill({json:{configured:true,available:true}}));
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await button('卸载 ONLYOFFICE').click();
  const uninstall=page.getByRole('dialog',{name:'卸载ONLYOFFICE？'});
  expect(await uninstall.innerText()).toContain('ONLYOFFICE '+officePackage.version+' 插件包');
  expect(await uninstall.innerText()).toContain('当前账号和主机');
  await uninstall.getByRole('button',{name:'取消',exact:true}).click();
  await button('卸载 ONLYOFFICE').click();
  await uninstall.getByRole('button',{name:'卸载',exact:true}).click();
  await button('安装 ONLYOFFICE').click();
  await button('卸载 ONLYOFFICE').waitFor();
  await button('返回应用中心').click();
  await page.getByRole('region',{name:'已固定'}).getByRole('article',{name:'Word 文档'}).waitFor();
 }finally{await page.close();}
},30000);

it.each([390,1440])('covers application pins while a document is active and restores the workspace at %i px',async width=>{
 const phone=width===390,page=await openMarket(width);
 try{
  const word=page.getByRole('region',{name:'已固定'}).getByRole('article',{name:'Word 文档'});
  await word.getByRole('button',{name:'打开Word 文档',exact:true}).click();
  const launcher=page.getByRole('main',{name:'Word 文档开始页',exact:true});
  await launcher.waitFor();
  // Inert pins cannot receive clicks, but they can still paint above an active document.
  const pin=page.locator('.market-pin .market-pin-toggle').first();
  const clip=await pin.boundingBox();
  expect(clip).not.toBeNull();
  const capture=(style?:string)=>page.screenshot({clip:clip!,animations:'disabled',style});
  const actual=await capture();
  const withoutPins=await capture('.market-pin-toggle {visibility:hidden!important}');
  expect(actual.equals(withoutPins),'The workspace pin must not change the document pixels').toBe(true);
  if(phone){
   expect(await page.locator('.android-detail-title h1').innerText()).toBe('Word 文档');
   await page.getByRole('button',{name:'返回应用中心',exact:true}).click();
   expect(await page.locator('.android-detail-title h1').innerText()).toBe('应用中心');
  }else await page.getByRole('tab',{name:'工作区',exact:true}).click();
  await word.waitFor();
  expect(await launcher.isVisible()).toBe(false);
  await page.getByRole('tab',{name:'Word 文档',exact:true}).click();
  await launcher.waitFor();
  await page.getByRole('button',{name:'关闭 Word 文档',exact:true}).click();
  await word.waitFor();
 }finally{await page.close();}
},30000);

it.each(['classic','navigator'])('keeps the Chen dialog close target and pinned app actions independently accessible in %s',async theme=>{
 const page=await browser.newPage({viewport:{width:1220,height:860}});
 page.setDefaultTimeout(8000);
 try{
  await page.addInitScript(theme=>localStorage.setItem('mac-butler.interface-theme',theme),theme);
  await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&applications=1');
  const close=page.getByRole('button',{name:'关闭就绪中心',exact:true});
  await close.waitFor();
  expect(await close.locator('svg').isVisible()).toBe(true);
  expect((await close.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  await close.click();
  const word=page.getByRole('region',{name:'已固定'}).getByRole('article',{name:'Word 文档'});
  const open=word.getByRole('button',{name:'打开Word 文档'});
  await open.waitFor();
  expect(await open.locator('svg').isVisible()).toBe(true);
  expect(await word.getByRole('button').count()).toBe(2);
  await page.setViewportSize({width:360,height:720});
  expect(await open.locator('svg').isVisible()).toBe(false);
  await word.getByRole('button',{name:'Word 文档，固定到应用中心'}).click();
  await word.waitFor({state:'detached'});
  expect(await page.getByRole('main',{name:'应用中心'}).isVisible()).toBe(true);
 }finally{await page.close();}
},20000);

it.each([390,1440])('requires confirmation for optional Office engines and protects external installs at %i px',async width=>{
 const page=await openMarket(width);
 try{
  const posts:unknown[]=[];
  await page.route('**/api/office-components',route=>{
   if(route.request().method()==='POST')posts.push(route.request().postDataJSON());
   return route.fulfill({json:[
    {id:'office',available:'26.8.3',source:posts.length?'managed':'missing',version:posts.length?'26.8.3':undefined,downloadSize:221377373},
    {id:'kit',source:'external',version:'0.1.5'}]});
  });
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('管理应用').click();
  await button('安装 LibreOffice').click();
  expect(posts).toHaveLength(0);
  await button('取消').click();
  expect(posts).toHaveLength(0);
  await button('安装 LibreOffice').click();
  await button('确认安装').click();
  await button('卸载 LibreOffice').waitFor();
  expect(posts).toEqual([{id:'office',action:'install'}]);
  expect(await button('卸载 LibreOfficeKit').count()).toBe(0);
  const group=page.getByRole('region',{name:'办公组件'});
  expect(await group.evaluate(e=>e.scrollWidth<=e.clientWidth)).toBe(true);
  await page.getByLabel('搜索管理的应用').fill('libreofficekit');
  expect(await button('卸载 LibreOffice').count()).toBe(0);
  expect(await group.innerText()).toContain('本机已有');
 }finally{await page.close();}
},30000);
