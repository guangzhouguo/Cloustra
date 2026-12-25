import {openMspaceSource} from './fixtures/mspace-navigation';
import {beforeAll,afterAll,expect,it} from 'vitest';
import {realpath,mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer as httpServer,type Server} from 'node:http';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,webkit,type Browser} from 'playwright-core';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {SessionFileStore} from '../src/server/uw/session-files';
import {UwDocuments} from '../src/server/uw/documents';
import {blankOfficeFile} from '../src/client/blank-office';
import {LIBRARY_WORKSPACE_ID} from '../src/shared/office-workspace';
import {CodexAdapter} from '../src/server/adapters/codex';
let root:string,origin:string,api:Server,vite:ViteDevServer,browser:Browser,store:Store,close:()=>Promise<void>;
beforeAll(async()=>{
 root=await realpath(await mkdtemp(join(tmpdir(),'file-center-browser-')));const home=join(root,'home');await mkdir(home);await writeFile(join(home,'主机原件.txt'),'主机内容');store=new Store(join(root,'state.sqlite'));
 const sessionFiles=new SessionFileStore({dataDir:root,assertThread:async()=>{},readContext:async id=>({sessionId:id,cwd:home,projectRoots:[]})});
 const documents=new UwDocuments({directory:join(root,'documents'),sessionFiles});
 const app=createApp({store,sessionFiles,uwDocuments:documents,dataDir:root,projectRoot:root,hostFilesHome:home,adapter:new CodexAdapter({codexHome:join(root,'empty')}),token:'fixture-token',credentialConfigured:false,runtime:{send:async()=>{throw Error('no messages');},stop:async()=>{},close:async()=>{}}});close=async()=>{await app.locals.closeUploadTransfers();await documents.close();sessionFiles.close();await app.locals.closeFriends?.();};
 api=httpServer(app);await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));
 vite=await createServer({cacheDir:join(root,'vite'),server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':{target:`http://127.0.0.1:${(api.address() as {port:number}).port}`,changeOrigin:false}}},logLevel:'silent'});await vite.listen();origin=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}`;
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader']});await mkdir('.local/test-artifacts/file-center',{recursive:true});
},30000);
afterAll(async()=>{await browser?.close();await vite?.close();if(api){api.closeAllConnections();await new Promise<void>(done=>api.close(()=>done()));}await close?.();store?.close();if(root)await rm(root,{recursive:true,force:true,maxRetries:3});},30000);

it('uploads, previews, recovers a lost rename reply, moves and restores a file using real host APIs',async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(10000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 try{
  await page.goto(origin+'/tests/fixtures/host-file-center.html');const center=page.getByRole('main',{name:'主机文件中心',exact:true});await center.getByText('这里还没有文件',{exact:true}).waitFor();await center.getByRole('button',{name:'我的文件',exact:true}).click();
  await center.getByLabel('选择上传文件',{exact:true}).setInputFiles([{name:'报告.html',mimeType:'text/html',buffer:Buffer.from('<script>window.untrustedFileRan=true</script>中文原文')},{name:'项目说明.md',mimeType:'text/plain',buffer:Buffer.from('# 项目说明')}]);
  await center.getByRole('button',{name:'打开文件 报告.html',exact:true}).waitFor();await expect.poll(()=>center.getByRole('button',{name:'上传文件',exact:true}).isEnabled()).toBe(true);
  await center.getByRole('button',{name:'新建文件夹',exact:true}).click();const create=page.getByRole('dialog',{name:'新建文件夹',exact:true});await create.getByLabel('文件或文件夹名称').fill('归档');await create.getByRole('button',{name:'保存',exact:true}).click();await center.getByRole('button',{name:'打开文件夹 归档',exact:true}).waitFor();
  await page.screenshot({path:'.local/test-artifacts/file-center/desktop.png',fullPage:true});
  await center.getByLabel('选择 报告.html',{exact:true}).check();await center.getByRole('button',{name:'重命名',exact:true}).click();const rename=page.getByRole('dialog',{name:'重命名',exact:true});await rename.getByLabel('文件或文件夹名称').fill('正式报告.html');let lost=false;
  await page.route('**/api/files/actions',async route=>{if(!lost&&route.request().postDataJSON()?.action==='rename'){lost=true;const response=await route.fetch();expect(response.status()).toBe(200);return route.abort('failed');}return route.continue();});
  await rename.getByRole('button',{name:'保存',exact:true}).click();await rename.getByRole('button',{name:'核对同一次操作',exact:true}).click();await center.getByRole('button',{name:'打开文件 正式报告.html',exact:true}).waitFor();
  await center.getByRole('button',{name:'打开文件 正式报告.html',exact:true}).click();const details=page.getByRole('dialog',{name:'文件详情',exact:true});await expect.poll(()=>details.locator('pre').textContent()).toContain('<script>window.untrustedFileRan=true</script>');expect(await page.evaluate(()=>Boolean((window as any).untrustedFileRan))).toBe(false);
  expect(await details.evaluate(el=>el.matches(':modal'))).toBe(false);
  await page.setViewportSize({width:390,height:844});await expect.poll(()=>details.evaluate(el=>el.matches(':modal'))).toBe(true);
  await page.setViewportSize({width:1440,height:1000});await expect.poll(()=>details.evaluate(el=>el.matches(':modal'))).toBe(false);
  await center.getByRole('button',{name:'打开文件 项目说明.md',exact:true}).click();
  await expect.poll(()=>details.locator('pre').textContent()).toBe('# 项目说明');
  await center.getByRole('button',{name:'打开文件 正式报告.html',exact:true}).click();
  await expect.poll(()=>details.locator('pre').textContent()).toContain('中文原文');
  await details.getByLabel('选择文件新版本',{exact:true}).setInputFiles({name:'正式报告.html',mimeType:'text/html',buffer:Buffer.from('新版本正文')});await expect.poll(()=>details.locator('pre').textContent()).toBe('新版本正文');await details.getByRole('button',{name:'版本历史',exact:true}).click();await details.getByRole('button',{name:'恢复此版本',exact:true}).click();await details.getByRole('button',{name:'预览',exact:true}).click();await expect.poll(()=>details.locator('pre').textContent()).toContain('中文原文');await details.getByRole('button',{name:'关闭文件详情',exact:true}).click();
  await center.getByLabel('选择 正式报告.html',{exact:true}).check();await center.getByRole('button',{name:'移动到',exact:true}).click();const move=page.getByRole('dialog',{name:'移动到文件夹',exact:true});await move.getByRole('button',{name:'进入目标文件夹 归档',exact:true}).click();await move.getByRole('button',{name:'选择此位置',exact:true}).click();await expect.poll(()=>center.getByRole('button',{name:'打开文件 正式报告.html',exact:true}).count()).toBe(0);
  await center.getByRole('button',{name:'打开文件夹 归档',exact:true}).click();await center.getByRole('button',{name:'打开文件 正式报告.html',exact:true}).waitFor();await center.getByLabel('选择 正式报告.html',{exact:true}).check();await center.getByRole('button',{name:'移入回收站',exact:true}).click();await page.getByRole('dialog',{name:'移入回收站',exact:true}).getByRole('button',{name:'确认移入回收站',exact:true}).click();await center.getByRole('heading',{name:'这里还没有文件',exact:true}).waitFor();
  await center.getByRole('navigation',{name:'文件中心分类'}).getByRole('button',{name:/回收站/}).click();await center.getByRole('button',{name:'恢复',exact:true}).click();await center.getByRole('heading',{name:'回收站是空的',exact:true}).waitFor();
  await center.getByRole('navigation',{name:'文件中心分类'}).getByRole('button',{name:/我的文件/}).click();await center.getByRole('button',{name:'打开文件夹 归档',exact:true}).click();await center.getByRole('button',{name:'打开文件 正式报告.html',exact:true}).waitFor();expect(errors).toEqual([]);
 }finally{await page.close();}
},60000);

it('opens from the application center with no sessions and works at phone widths with honest source status',async()=>{
 const page=await browser.newPage({viewport:{width:1320,height:900}});page.setDefaultTimeout(10000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 try{
  await page.route('**/api/bootstrap',route=>route.fulfill({contentType:'application/json',body:JSON.stringify({csrfToken:'fixture-token',settings:{model:'deepseek-v4-flash',baseUrl:'https://api.deepseek.com/anthropic',credentialConfigured:false,runtime:'fixture'},system:{hostname:'验证主机',platform:'linux',architecture:'x64',uptimeSeconds:100,cpuCount:4,loadAverage:[0],totalMemory:1024,freeMemory:512,appRoot:'/fixture',observedAt:''},adapters:[],messages:[],tasks:[]})}));
  await page.route('**/api/workspace/directory*',route=>route.fulfill({contentType:'application/json',body:JSON.stringify({projects:[],sessions:[],observedAt:'',sync:{available:true,note:''}})}));
  await page.route('**/api/host/capabilities',route=>route.fulfill({contentType:'application/json',body:JSON.stringify({observedAt:'',checking:false,archivedConnections:0,features:[]})}));
  await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&home=1&applications=1');
  const setup=page.getByRole('button',{name:'稍后设置',exact:true});
  const files=page.getByRole('button',{name:'打开文件管理',exact:true});
  await page.addLocatorHandler(setup,()=>setup.click());
  await files.click();
  const center=page.getByRole('main',{name:'主机文件中心',exact:true});await center.waitFor();
  expect(await page.getByRole('region',{name:'应用文件选择',exact:true}).count()).toBe(0);
  for(const width of [390,320,820]){await page.setViewportSize({width,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);expect(await center.evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);}
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:'.local/test-artifacts/file-center/mobile.png',fullPage:true});
  await center.getByLabel('文件位置',{exact:true}).selectOption('sources');await center.getByRole('heading',{name:'手机相册自动备份',exact:true}).waitFor();await expect.poll(()=>center.locator('.file-center-sources').textContent()).toContain('尚未接入应用内部数据');expect(await center.getByRole('button',{name:'开启自动备份',exact:true}).count()).toBe(0);
  await page.screenshot({path:'.local/test-artifacts/file-center/mobile-sources.png',fullPage:true});expect(errors).toEqual([]);
 }finally{await page.close();}
},45000);

it('selects an application for the original M document from the host file center without importing a copy',async()=>{
 const threadId='11111111-1111-4111-8111-111111111111';
 const documentId='22222222-2222-4222-8222-222222222222';
 const sourceBase=`/api/uw/codex/sessions/${threadId}/documents/${documentId}`;
 const file={id:'managed-entry',key:'m',name:'来源文档.docx',threadId,documentId,type:'document',available:true,sourcePath:'/fixture/report.docx',apps:[]};
 const descriptor={id:documentId,threadId,name:file.name,kind:'pdf',originalKind:'docx',revision:2,pageCount:1,sourcePath:file.sourcePath,downloadUrl:`${sourceBase}/download?revision=2`};
 const page=await browser.newPage();page.setDefaultTimeout(10000);
 let reads=0;const mutations:string[]=[];
 try{
  page.on('request',request=>{if(request.method()==='POST')mutations.push(new URL(request.url()).pathname);});
  await page.route('**/api/files/sessions?*',route=>route.fulfill({json:{items:[file],total:1,nextOffset:null}}));
  await page.route(`**${sourceBase}{,?*}`,route=>{reads++;return route.fulfill({json:descriptor});});
  await page.goto(origin+'/tests/fixtures/host-file-center.html?windows=1');
  await page.getByRole('button',{name:'会话文件'}).click();
  await page.getByRole('checkbox',{name:'仅看 M 空间'}).check();
  await page.getByText(/主机尚不支持按会话查看 M 文件/).waitFor();
  expect(await page.getByRole('checkbox',{name:'仅看 M 空间'}).isChecked()).toBe(false);
  const choose=page.getByRole('button',{name:'打开方式 来源文档.docx',exact:true});await choose.waitFor();expect(reads).toBe(0);
  await choose.click();const options=page.getByRole('dialog',{name:'打开方式 · 来源文档.docx',exact:true});
  await options.getByRole('button',{name:/Word 文档/}).waitFor();expect(reads).toBe(1);
  await options.getByRole('button',{name:/分页阅读与批注/}).click();
  await options.waitFor({state:'detached'});await page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true}).waitFor();
  expect(mutations.filter(path=>path==='/api/files/import'||path.includes('/documents/open')||path.includes('/documents/upload'))).toEqual([]);
 }finally{await page.close();}
},30000);

it('filters M files by their originating session and keeps the general session catalog available',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(6000);
 const originId='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
 const sessions=[{threadId:originId,title:'设计',count:1},{threadId:other,title:'日程',count:1}];
 const items=sessions.map(({threadId})=>({id:threadId,threadId,name:'资料.txt',sourcePath:'/资料/'+threadId+'/资料.txt',available:true}));
 const writes:string[]=[];
 try{
  await page.route('**/api/files/sessions?*',route=>{
   const params=new URL(route.request().url()).searchParams;
   const mspace=params.get('mspace')==='1',owner=params.get('owner');
   const files=mspace?items.filter(item=>!owner||item.threadId===owner):[{...items[0],name:'附件.txt'}];
   return route.fulfill({json:{items:files,total:files.length,nextOffset:null,...(mspace?{sessions}:{})}});
  });
  page.on('request',request=>{if(request.method()==='POST')writes.push(new URL(request.url()).pathname);});
  await page.goto(origin+'/tests/fixtures/host-file-center.html');
  await page.getByLabel('文件位置',{exact:true}).selectOption('sessions');
  await page.getByText('附件.txt',{exact:true}).waitFor();
  await page.getByRole('checkbox',{name:'仅看 M 空间'}).check();
  const catalog=page.locator('.file-center-session-files'),filter=page.getByLabel('按会话筛选 M 文件');
  await expect.poll(()=>catalog.getByText('资料.txt',{exact:true}).count()).toBe(2);
  await filter.selectOption(other);
  const row=catalog.getByRole('button',{name:/资料.txt.*日程/});
  await row.waitFor();
  expect(await catalog.getByText('设计',{exact:true}).count()).toBe(0);
  await row.dispatchEvent('pointerdown',{pointerType:'touch',pointerId:7,button:0,clientX:60,clientY:300});
  const source=page.getByRole('dialog',{name:'资料.txt',exact:true});
  await source.getByText(items[1].sourcePath,{exact:true}).waitFor();
  await row.dispatchEvent('pointerup',{pointerType:'touch',pointerId:7});
  await source.getByRole('button',{name:'关闭资料.txt'}).click();
  await page.getByRole('checkbox',{name:'仅看 M 空间'}).uncheck();
  await catalog.getByText('附件.txt',{exact:true}).waitFor();
  expect(writes).toEqual([]);
 }finally{await page.close();}
},20000);

it('opens the chosen chat and stages a file after explicit confirmation from the inspector',async()=>{
 const page=await browser.newPage({viewport:{width:1390,height:890}});page.setDefaultTimeout(10000);
 const name='草稿确认.txt',items:unknown[]=[],posts:string[]=[];
   const thread={id:'11111111-1111-4111-8111-111111111111',provider:'codex',title:'工作流会话',cwd:'/fixture',model:null,updatedAt:'2026-10-19T00:00:00Z',archived:false,state:'idle',stateSource:'fixture',capabilities:{read:true,send:true,interrupt:false}};
   const detail={session:thread,items,coverage:'full',coverageNote:'fixture',totalItems:items.length,usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'fixture',note:''},observedAt:'2026-10-19T00:00:00Z'};
 try{
  const upload=await page.request.post(origin+'/api/files/upload?'+new URLSearchParams({requestId:crypto.randomUUID(),name}),{data:Buffer.from('保存到草稿，稍后确认。'),headers:{'X-Butler-Token':'fixture-token','X-File-Name':encodeURIComponent(name),'Content-Type':'application/octet-stream'}});
  expect(upload.status()).toBe(201);
  page.on('request',request=>{if(request.method()==='POST')posts.push(new URL(request.url()).pathname);});
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   let value:unknown;
   if(path==='/api/apps/codex/bridge')value={state:'ready',canSend:true,reason:'verified'};
   else if(path==='/api/workspace/directory')value={projects:[{id:'22222222-2222-4222-8222-222222222222',name:'工作流项目',roots:['/fixture'],nativeProjectId:null}],sessions:[{id:'33333333-3333-4333-8333-333333333333',projectId:'22222222-2222-4222-8222-222222222222',nativeThreadId:thread.id,title:thread.title,cwd:thread.cwd,updatedAt:thread.updatedAt,archived:false,agent:'codex',collaboration:'execute_reply',summary:thread}],sync:{available:true,note:''},observedAt:thread.updatedAt};
   else if(path.endsWith('/sync'))value={type:'snapshot',cursor:'fixture',detail};
   else if(path==='/api/uw/codex/sessions/'+thread.id)value={threadId:thread.id,messages:[],tasks:[],canSend:true,reason:'fixture'};
   else if(path.endsWith('/documents'))value={items:[]};
   else if(path==='/api/apps/codex/sessions/'+thread.id)value=detail;
   else if(path==='/api/host/capabilities')value={observedAt:'',checking:false,archivedConnections:0,features:[]};
   if(value)return route.fulfill({json:value});
   return route.continue();
  });
  await page.route('**/api/bootstrap',route=>route.fulfill({contentType:'application/json',body:JSON.stringify({csrfToken:'fixture-token',settings:{model:'deepseek-v4-flash',baseUrl:'https://api.deepseek.com/anthropic',credentialConfigured:false,runtime:'fixture'},system:{hostname:'验证主机',platform:'linux',architecture:'x64',uptimeSeconds:100,cpuCount:4,loadAverage:[0],totalMemory:1024,freeMemory:512,appRoot:'/fixture',observedAt:''},adapters:[],messages:[],tasks:[]})}));
  await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&home=1&applications=1');
  const setup=page.getByRole('button',{name:'稍后设置',exact:true});await page.addLocatorHandler(setup,()=>setup.click());
  await page.getByRole('button',{name:'打开文件管理',exact:true}).click();
  const center=page.getByRole('main',{name:'主机文件中心',exact:true});
  await center.getByRole('button',{name:'打开文件 '+name,exact:true}).click();
  await center.getByText('保存到草稿，稍后确认。',{exact:true}).waitFor();
  await page.screenshot({path:'.local/test-artifacts/file-center/inspector.png'});
  await center.getByRole('button',{name:'添加到会话…'}).click();
  await center.getByRole('dialog',{name:'添加到会话',exact:true}).getByRole('button',{name:/工作流会话/}).click();
  const picker=page.getByRole('dialog',{name:'从文件中心添加'});await picker.waitFor();
  expect(posts).not.toContain('/api/files/draft');
  await picker.getByRole('button',{name:'添加到草稿（1）'}).click();
  await page.getByRole('button',{name:'移除文件 '+name}).waitFor();
  expect(posts.filter(p=>p==='/api/files/draft')).toHaveLength(1);
  expect(posts.filter(p=>p.includes('/messages')||p.endsWith('/session')||p.endsWith('/send'))).toEqual([]);
 }finally{await page.close();}
},40000);

it.each(['desktop','phone','webkit'])('selects across locations and preserves the unsent composer on %s',async device=>{
 const mobile=device!=='desktop',extra=device==='webkit'?await webkit.launch():null;
 const page=await (extra??browser).newPage({viewport:{width:mobile?390:1360,height:mobile?844:900},isMobile:mobile,hasTouch:mobile});
 page.setDefaultTimeout(10000);
 const errors:string[]=[],posts:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{if(r.method()==='POST')posts.push(new URL(r.url()).pathname);});
 const name='行程-'+device+'.txt',photo='西湖-'+device+'.png';
 try{
  for(const [filename,data] of [[name,Buffer.from('杭州行程')],[photo,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGM4AAAAwgDBUl5XUQAAAABJRU5ErkJggg==','base64')]] as const){
   const upload=await page.request.post(origin+'/api/files/upload?'+new URLSearchParams({requestId:crypto.randomUUID(),name:filename}),{data,headers:{'X-Butler-Token':'fixture-token','X-File-Name':encodeURIComponent(filename),'Content-Type':'application/octet-stream'}});
   expect(upload.status()).toBe(201);
  }
  await page.goto(origin+'/tests/fixtures/host-file-center.html?composer=1');
  const text=page.getByLabel('消息',{exact:true});await text.fill('保留未发送内容');
  const sources=page.getByRole('dialog',{name:'添加文件',exact:true});
  const trigger=page.getByRole('button',{name:'添加图片或文件',exact:true});
  const showSources=async()=>{
   if(mobile)await page.getByRole('button',{name:'更多输入功能'}).click();
   expect(await page.locator('.composer-tools-panel>button').count()).toBe(1);
   await trigger.click();await sources.waitFor();
   expect(await sources.evaluate(el=>{const r=el.getBoundingClientRect();return r.x>=0&&r.y>=0&&r.bottom<=innerHeight+1&&r.right<=innerWidth+1;})).toBe(true);
  };
  const open=async()=>{
   await showSources();
   await sources.getByRole('button',{name:'从文件中心选择',exact:true}).click();
  };
  await showSources();
  if(mobile)await sources.getByRole('button',{name:'关闭'}).click();
  else{
   await sources.getByRole('button',{name:'从本机选择'}).press('ArrowDown');
   expect(await sources.getByRole('button',{name:'从文件中心选择'}).evaluate(el=>document.activeElement===el)).toBe(true);
   await page.keyboard.press('Escape');
  }
  await sources.waitFor({state:'detached'});
  await showSources();
  const choose=page.waitForEvent('filechooser');
  await sources.getByRole('button',{name:'从本机选择'}).click();
  await (await choose).setFiles([]);
  await sources.waitFor({state:'detached'});
  expect(await text.inputValue()).toBe('保留未发送内容');expect(posts).toEqual([]);
  await open();const picker=page.getByRole('dialog',{name:'从文件中心添加'});
  await picker.getByRole('button',{name:'预览文件 '+name,exact:true}).waitFor();
  await page.screenshot({path:'.local/test-artifacts/file-center/choose-'+device+'.png'});
  const search=picker.getByRole('searchbox');await search.fill(name);await search.press('Enter');
  await picker.getByRole('button',{name:'预览文件 '+name,exact:true}).click();
  await picker.getByText('杭州行程',{exact:true}).waitFor();
  await picker.getByRole('button',{name:'选择',exact:true}).click();
  if(mobile)await picker.getByLabel('文件位置').selectOption('files');
  else await picker.getByRole('button',{name:'我的文件'}).click();
  await picker.getByLabel('文件类型',{exact:true}).selectOption('image');
  await picker.getByLabel('选择 '+photo,{exact:true}).check();
  await picker.getByRole('button',{name:'已选 2 项'}).click();
  expect(await picker.getByRole('checkbox',{checked:true}).count()).toBe(2);
  expect(await picker.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await page.screenshot({path:'.local/test-artifacts/file-center/picker-'+device+'.png'});
  await picker.getByRole('button',{name:'添加到草稿（2）'}).click();
  await picker.waitFor({state:'detached'});expect(await text.inputValue()).toBe('保留未发送内容');
  const remove=page.getByRole('button',{name:'移除文件 '+name});
  await remove.waitFor();await page.locator('.codex-draft-image.ready').waitFor();
  expect(posts).toEqual(['/api/files/draft','/api/files/draft']);
  await open();
  if(mobile)await picker.getByLabel('文件位置').selectOption('files');
  else await picker.getByRole('button',{name:'我的文件'}).click();
  const matching=picker.locator('.fc-pick').filter({hasText:name});
  await matching.getByText('已在草稿中').waitFor();
  expect(await matching.count()).toBe(1);
  expect(await matching.getByRole('checkbox').isDisabled()).toBe(true);
  await picker.getByRole('button',{name:'取消',exact:true}).click();await remove.click();
  expect(await text.inputValue()).toBe('保留未发送内容');expect(errors).toEqual([]);
 }finally{await page.close();await extra?.close();}
},45000);

it('edits a library workbook in place and reopens the same entry after a page reload',async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:1000}});
 const name='原件报价表.xlsx',file=blankOfficeFile('excel',name);
 try{
  await page.goto(origin+'/tests/fixtures/host-file-center.html?windows=1');
  const upload=page.waitForResponse(r=>r.url().includes('/api/files/upload?')&&r.request().method()==='POST');
  await page.getByLabel('选择上传文件',{exact:true}).setInputFiles({name,mimeType:file.type,buffer:Buffer.from(await file.arrayBuffer())});
  const reply=await upload;expect(reply.ok()).toBe(true);
  const {items:[entry]}=await reply.json(),base='/api/uw/codex/sessions/'+LIBRARY_WORKSPACE_ID+'/documents/'+entry.id;
  const open=async()=>{
   await page.getByRole('listitem').filter({hasText:name}).getByRole('button',{name:/编辑原件/}).click();
   await page.getByRole('dialog').getByRole('button',{name:/Excel 表格/}).click();
   return page.getByRole('textbox',{name:'Sheet1 A1',exact:true});
  };
  const cell=await open();await cell.fill('2980');
  const saved=page.waitForResponse(r=>new URL(r.url()).pathname===base+'/content'&&r.request().method()==='POST');
  await page.getByRole('button',{name:/保存 Excel/}).click();
  const result=await saved;expect(result.ok()).toBe(true);expect(await result.json()).toMatchObject({id:entry.id,revision:entry.revision+1});
  await page.reload();expect(await (await open()).inputValue()).toBe('2980');
  const catalogue=await (await page.request.get(origin+'/api/files?q='+encodeURIComponent(name))).json();
  expect(catalogue.items.map((item:{id:string})=>item.id)).toEqual([entry.id]);
 }finally{await page.close();}
},60000);

it('saves Word visual edits to the library original when closing the tab',async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:1000}});
 const file=blankOfficeFile('word','验收原件.docx'),text='保存回大脑文件库';
 try{
  await page.goto(origin+'/tests/fixtures/host-file-center.html?windows=1');
  await page.getByLabel('选择上传文件',{exact:true}).setInputFiles({name:file.name,mimeType:file.type,buffer:Buffer.from(await file.arrayBuffer())});
  const open=async()=>{
   await page.getByRole('button',{name:'编辑原件 '+file.name,exact:true}).click();
   await page.getByRole('dialog',{name:'编辑文件库原件'}).getByRole('button',{name:/Word 文档/}).click();
  };
  await open();
  const word=page.frameLocator('iframe[title="Word 可视化编辑"]');
  await word.locator('.docx-paragraph-fragment').first().click({position:{x:5,y:8},timeout:30000});
  await page.keyboard.insertText(text);await word.getByText(text,{exact:true}).waitFor();
  await page.getByRole('button',{name:'关闭 '+file.name,exact:true}).click();
  await page.getByRole('button',{name:'保存并退出',exact:true}).click();
  await page.getByRole('dialog',{name:'文件库原件编辑器'}).waitFor({state:'detached'});
  await open();await word.getByText(text,{exact:true}).waitFor();
 }finally{await page.close();}
},60000);

it('saves Markdown to the original with its BOM and CRLF, reopens it, and keeps a draft after a conflict',async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),name='文件库记录.md';
 const bom=Buffer.from([0xef,0xbb,0xbf]),original=Buffer.concat([bom,Buffer.from('# 记录\r\n原始文字')]);
 const edited=Buffer.concat([bom,Buffer.from('# 记录\r\n原始文字（更新）')]);
 try{
  await page.goto(origin+'/tests/fixtures/host-file-center.html?windows=1');
  const uploaded=page.waitForResponse(r=>r.url().includes('/api/files/upload?')&&r.request().method()==='POST');
  await page.getByLabel('选择上传文件',{exact:true}).setInputFiles({name,mimeType:'text/markdown',buffer:original});
  const initial=await uploaded;expect(initial.ok()).toBe(true);
  const {items:[entry]}=await initial.json();
  await page.getByRole('button',{name:'打开文件 '+name,exact:true}).click();
  const details=page.getByRole('dialog',{name:'文件详情',exact:true});
  const copied=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/files/actions'&&r.request().method()==='POST');
  await details.getByRole('button',{name:'另存副本',exact:true}).click();
  const copyReply=await copied;expect(copyReply.ok()).toBe(true);const {items:[copy]}=await copyReply.json();
  expect(copy.id).not.toBe(entry.id);expect(copy.name).not.toBe(name);expect(copy.parentId).toBe(entry.parentId);
  await details.getByRole('heading',{name:copy.name,exact:true}).waitFor();await details.getByRole('button',{name:'关闭文件详情',exact:true}).click();
  const open=async()=>{await page.getByRole('button',{name:'编辑原件 '+name,exact:true}).click();};
  const editor=page.getByRole('textbox',{name:'文件文本内容',exact:true});
  const append=async(text:string)=>{await editor.click();await page.keyboard.press('ControlOrMeta+End');await page.keyboard.insertText(text);};
  await open();await page.getByRole('button',{name:'源码',exact:true}).click();await append('（更新）');
  await page.getByRole('button',{name:'关闭 '+name,exact:true}).click();
  await page.getByRole('button',{name:'保存并退出',exact:true}).click();await editor.waitFor({state:'detached'});
  const download=(revision:number)=>page.request.get(origin+'/api/files/'+entry.id+'/download?revision='+revision);
  expect(await (await download(entry.revision+1)).body()).toEqual(edited);
  expect(await (await page.request.get(origin+'/api/files/'+copy.id+'/download?revision='+copy.revision)).body()).toEqual(original);
  await open();await page.getByRole('button',{name:'源码',exact:true}).click();
  expect(await editor.innerText()).toContain('原始文字（更新）');await append(' 本地草稿');
  const newer=Buffer.from('# 外部修改\n');
  const replace=await page.request.post(origin+'/api/files/upload?'+new URLSearchParams({requestId:crypto.randomUUID(),replaceId:entry.id,revision:String(entry.revision+1),name}),{data:newer,headers:{'X-Butler-Token':'fixture-token','X-File-Name':encodeURIComponent(name),'Content-Type':'application/octet-stream'}});
  expect(replace.ok()).toBe(true);
  await page.getByRole('button',{name:'保存到原件',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'修改仍保留'}).waitFor();
  expect(await editor.innerText()).toContain('本地草稿');expect(await (await download(entry.revision+2)).body()).toEqual(newer);
 }finally{await page.close();}
},60000);

it('draws on a PNG in the bundled PhotoCraft engine, saves and reopens the same library image',async()=>{
 const sharp=(await import('sharp')).default,name='原图绘画.png';
 const source=await sharp({create:{width:128,height:128,channels:3,background:'#28d324'}}).png().toBuffer();
 const page=await browser.newPage({viewport:{width:1240,height:850}});page.setDefaultTimeout(12000);
 try{
  await page.goto(origin+'/tests/fixtures/host-file-center.html?windows=1');
  const uploaded=page.waitForResponse(r=>r.url().includes('/api/files/upload?')&&r.request().method()==='POST');
  await page.getByLabel('选择上传文件',{exact:true}).setInputFiles({name,mimeType:'image/png',buffer:source});
  const {items:[entry]}=await(await uploaded).json(),open=()=>page.getByRole('button',{name:'编辑原件 '+name,exact:true}).click();
  await open();
  const frame=page.locator('iframe[title="PhotoCraft 原件画布"]');
  // Wait for the *actual source pixels* (the native WebGL canvas also starts with a blank document).
  let point:{x:number;y:number}|undefined;
  await expect.poll(async()=>{
   if(!await frame.isVisible())return false;
   const rect=await frame.boundingBox();if(!rect||rect.width<10||rect.height<10)return false;
   const {data,info}=await sharp(await frame.screenshot()).removeAlpha().raw().toBuffer({resolveWithObject:true});
   let x=0,y=0,n=0;
   for(let j=0;j<info.height;j+=3)for(let i=0;i<info.width;i+=3){
    const p=(j*info.width+i)*3;if(Math.abs(data[p]-40)<3&&Math.abs(data[p+1]-211)<3&&Math.abs(data[p+2]-36)<3){x+=i;y+=j;n++;}
   }
   if(n>20)point={x:rect.x+x/n,y:rect.y+y/n};return !!point;
  },{timeout:60000}).toBe(true);
  await page.mouse.move(point!.x,point!.y);await page.mouse.down();await page.mouse.move(point!.x+12,point!.y+9,{steps:8});await page.mouse.up();
  const receipt=page.waitForResponse(r=>r.url().includes('/'+entry.id+'/native?')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'保存图片原件',exact:true}).click();
  const response=await receipt;expect(await response.json()).toMatchObject({id:entry.id,revision:entry.revision+1});
  const download=await page.request.get(origin+'/api/files/'+entry.id+'/download?revision='+(entry.revision+1));expect(download.ok()).toBe(true);
  const pixels=await sharp(await download.body()).removeAlpha().raw().toBuffer();
  expect(pixels.length).toBe(128*128*3);
  expect(Array.from(pixels).some((v,i)=>v!==[40,211,36][i%3])).toBe(true);
  await page.reload();await open();
  await page.getByText(new RegExp('原件保存在.*版本 '+(entry.revision+1))).waitFor();
  await page.frameLocator('iframe[title="PhotoCraft 原件画布"]').locator('#photocraft_canvas').waitFor();
 }finally{await page.close();}
},100000);

it.each(['desktop','phone','webkit'])('uses the unified picker in Mspace without changing drafts on %s',async device=>{
 const mobile=device!=='desktop',extra=device==='webkit'?await webkit.launch():null;
 const page=await (extra??browser).newPage({viewport:{width:mobile?390:1360,height:mobile?844:900},isMobile:mobile,hasTouch:mobile});
 page.setDefaultTimeout(9000);
 const threadId=crypto.randomUUID(),name='西湖游览预算-'+device+'.csv',local='行程清单.md';
 const posts:string[]=[],errors:string[]=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{if(r.method()==='POST')posts.push(new URL(r.url()).pathname);});
 try{
  const upload=await page.request.post(origin+'/api/files/upload?'+new URLSearchParams({requestId:crypto.randomUUID(),name}),{data:Buffer.from('item,amount'),headers:{'X-Butler-Token':'fixture-token','X-File-Name':encodeURIComponent(name),'Content-Type':'application/octet-stream'}});
  expect(upload.status()).toBe(201);
  await page.goto(origin+'/tests/fixtures/host-file-center.html?mspace='+threadId);
  const panel=page.getByRole('region',{name:'Magic Space 文件空间'});
  await panel.getByText('当前会话还没有文件').waitFor();
  const localFile=page.waitForEvent('filechooser');
  await panel.getByRole('button',{name:'添加文件',exact:true}).click();
  await (await localFile).setFiles({name:local,mimeType:'text/markdown',buffer:Buffer.from('行程清单')});
  await panel.getByText(local,{exact:true}).waitFor();
  const folder=panel.getByRole('button',{name:'文件中心',exact:true});
  expect(await panel.locator(':scope > header').innerText()).toBe('Magic Space');
  expect(await folder.innerText()).toBe('文件中心');
  for(const width of [320,mobile?390:1360]){
   await page.setViewportSize({width,height:840});
   expect(await folder.locator('svg').isVisible()).toBe(true);
   expect(await panel.locator('.magic-space-actions').evaluate(row=>{
    const buttons=[...row.querySelectorAll('button')];
    return row.scrollWidth<=row.clientWidth+1&&buttons.every(b=>Math.abs(b.getBoundingClientRect().top-buttons[0].getBoundingClientRect().top)<1&&b.scrollWidth<=b.clientWidth+1);
   })).toBe(true);
   const size=(await folder.boundingBox())!;
   expect(Math.min(size.width,size.height)).toBeGreaterThanOrEqual(mobile?44:38);
  }
  await folder.click();
  const center=panel.getByRole('region',{name:'文件中心',exact:true});
  await center.getByRole('button',{name:'返回 M 空间',exact:true}).waitFor();
  const title=center.getByRole('heading',{name:'M 空间 · 杭州行程规划',exact:true});
  await title.waitFor();
  expect(await title.count()).toBe(1);
  await openMspaceSource(center,'主机目录');
  const host=panel.getByRole('region',{name:'主机文件浏览器',exact:true});
  await host.getByRole('button',{name:'查看文件 主机原件.txt',exact:true}).waitFor();
  await host.getByRole('button',{name:'‹ 返回文件中心',exact:true}).click();
  await openMspaceSource(center,'会话文件');
  const byProject=page.waitForRequest(req=>new URL(req.url()).searchParams.get('projectOf')===threadId);
  await center.getByLabel('按来源会话筛选',{exact:true}).selectOption('project');
  await byProject;
  const localRow=center.locator('.ms-row').filter({hasText:local});
  await localRow.getByText('已加入',{exact:true}).waitFor();
  expect(await localRow.getByRole('button',{name:'加入 '+local,exact:true}).count()).toBe(0);
  await openMspaceSource(center,'我的文件');
  await center.getByRole('button',{name:'分类筛选',exact:true}).click();
  await center.getByRole('button',{name:'表格',exact:true}).click();
  await center.getByRole('button',{name:'复制加入 '+name,exact:true}).waitFor();
  await center.getByRole('button',{name:'收藏 '+name,exact:true}).click();
  await center.getByRole('button',{name:'取消收藏 '+name,exact:true}).waitFor();
  await center.getByRole('button',{name:'多选',exact:true}).click();
  await center.getByLabel('选择 '+name,{exact:true}).check();
  await center.getByText('其他来源的 1 个文件将创建独立副本。').waitFor();
  for(const width of [320,390,844,1360]){
   await page.setViewportSize({width,height:width===844?390:820});
   expect(await center.evaluate(el=>[el,...el.querySelectorAll('header,footer,nav,.ms-browser,.ms-results,.ms-row')].every(e=>e.scrollWidth<=e.clientWidth+1))).toBe(true);
  }
  await page.setViewportSize({width:mobile?390:1360,height:840});
  const artifacts=process.env.BUTLER_TEST_ARTIFACTS??'.local/test-artifacts/file-center';
  await center.screenshot({path:join(artifacts,'space-'+device+'-picker.png')});
  await center.getByRole('button',{name:'加入 M 空间（1）'}).click();
  await panel.getByText(name,{exact:true}).waitFor();
  await panel.getByRole('button',{name:'列表视图'}).click();
  await expect.poll(()=>panel.locator('.magic-space-grid[data-layout=list] .magic-space-card').count()).toBe(2);
  await panel.getByRole('button',{name:'网格视图'}).click();
  await panel.screenshot({path:join(artifacts,'space-'+device+'.png')});
  expect(posts.filter(p=>p==='/api/files/space')).toHaveLength(1);
  expect(posts.some(p=>p.endsWith('/draft')||p.endsWith('/send')||p.includes('/messages'))).toBe(false);
  expect(errors).toEqual([]);
 }finally{await page.close();await extra?.close();}
},45000);
