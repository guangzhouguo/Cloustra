import {beforeAll,afterAll,it,expect,vi} from 'vitest';
import {DesktopFileSync} from '../src/server/desktop-file-sync';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer,type Server} from 'node:http';
import {createServer as viteServer,type ViteDevServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
let root:string,origin:string,home:string,source:string,server:Server,vite:ViteDevServer,browser:Browser,store:Store,close:()=>Promise<void>;
beforeAll(async()=>{
 root=await mkdtemp(join(tmpdir(),'sync-browser-'));home=join(root,'home');source=join(home,'工作资料');await mkdir(source,{recursive:true});await writeFile(join(source,'计划.txt'),'用于隔离验证的正文');store=new Store(join(root,'state.sqlite'));
 const app=createApp({store,dataDir:root,projectRoot:root,hostFilesHome:home,token:'fixture-token',credentialConfigured:false,adapter:new CodexAdapter({codexHome:join(root,'empty')}),runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});close=()=>app.locals.closeUploadTransfers();server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 const target=`http://127.0.0.1:${(server.address() as {port:number}).port}`;home=target+'/';vite=await viteServer({cacheDir:join(root,'vite-cache'),server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':{target,changeOrigin:false}}},logLevel:'silent'});await vite.listen();origin=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}`;browser=await chromium.launch({channel:'chrome',headless:true});await mkdir('.local/test-artifacts/file-sync',{recursive:true});
},30000);
afterAll(async()=>{await browser?.close();await vite?.close();if(server){server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));}await close?.();store?.close();if(root)await rm(root,{recursive:true,force:true,maxRetries:3});},30000);
it('configures a real background task, pauses it, changes rules safely and fits a phone viewport',async()=>{
 const page=await browser.newPage({viewport:{width:1360,height:1000}});page.setDefaultTimeout(15000);const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.addInitScript(({home,source})=>{(window as any).cloustraFileSync={targets:async()=>[{id:'brain',name:'验证大脑',brain:true}],folders:async()=>({items:[],breadcrumbs:[],nextOffset:null}),configure:async(input:any)=>{const response=await fetch('/api/files/sync/local-tasks',{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'fixture-token'},body:JSON.stringify({requestId:input.requestId,name:input.name,sourcePath:source,mode:input.mode,source:input.source,remoteUrl:home,targetName:'验证大脑',credentials:{cookie:'',csrfToken:'fixture-token'}})});const result=await response.json();if(!response.ok)throw Error(result.error);return result;}};},{home,source});
  const syncPage=async(english=false)=>{
   await page.goto(origin+'/tests/fixtures/host-file-center.html'+(english?'?language=en':''));
   const navigation=page.getByRole('navigation',{name:english?'File Center Classification':'文件中心分类'});
   await navigation.getByText(english?'Sync and manage':'同步与管理',{exact:true}).click();
   await navigation.getByRole('button',{name:english?'Sync jobs':'同步任务',exact:true}).click();
  };
  await syncPage();
  const run=vi.spyOn(DesktopFileSync.prototype,'runOnce').mockRejectedValueOnce(Object.assign(Error('denied'),{code:'EPERM'}));
  await page.getByRole('button',{name:'添加备份或同步来源',exact:true}).click();const create=page.getByRole('dialog',{name:'添加备份或同步来源',exact:true});await create.getByLabel('来源名称').fill('验证备份');await create.getByRole('button',{name:'选择本机目录并启用',exact:true}).click();
  const section=page.getByRole('region',{name:'此电脑的同步任务'});await section.getByRole('heading',{name:'验证备份',exact:true}).waitFor();
  await section.getByText('本机文件访问被拒绝。请检查文件夹权限后恢复同步。').waitFor();
  await syncPage(true);await page.getByText('Local file access was denied. Check the folder permissions before resuming sync.').waitFor();
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await page.setViewportSize({width:1360,height:1000});await syncPage();
  await section.getByRole('button',{name:'恢复',exact:true}).click();
  // A later periodic check can already show zero uploads. Assert the actual resume result.
  await expect.poll(()=>run.mock.calls.length).toBeGreaterThanOrEqual(2);
  await expect(run.mock.results[1].value).resolves.toMatchObject({uploaded:1});
  await expect.poll(()=>section.textContent(),{timeout:20000}).toContain('上次完成');await page.screenshot({path:'.local/test-artifacts/file-sync/desktop.png',fullPage:true});
  await section.getByRole('button',{name:'暂停',exact:true}).click();await section.getByRole('button',{name:'恢复',exact:true}).waitFor();await section.getByRole('button',{name:'规则',exact:true}).click();const rules=page.getByRole('dialog',{name:'同步和历史规则',exact:true});await rules.getByLabel('传输方式').selectOption('two-way');await rules.getByLabel('最多保留版本数').fill('2');await rules.getByRole('button',{name:'保存规则并重新核对',exact:true}).click();await expect.poll(()=>section.textContent()).toContain('双向同步');
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);await page.screenshot({path:'.local/test-artifacts/file-sync/mobile.png',fullPage:true});expect(errors).toEqual([]);
 }finally{vi.restoreAllMocks();await page.close();}
},60000);
