import {_electron} from 'playwright-core';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,existsSync,realpathSync} from 'node:fs';
import {dirname,join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
import {secureDirectory} from '../src/shared/private-files.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const option=name=>process.argv.find(value=>value.startsWith(name+'='))?.slice(name.length+1);
const displayOnly=process.argv.includes('--display-only');
if(process.platform!=='win32'||!option('--app-dir'))throw Error('Use --app-dir=<isolated Windows build package> on Windows');
const packageRoot=realpathSync.native(resolve(option('--app-dir'))),buildRoot=realpathSync.native(join(root,'.local/windows-build'));
assert.ok(packageRoot.toLowerCase().startsWith(buildRoot.toLowerCase()+sep),'Only a package in this checkout may be tested, never the installed app');
const executablePath=join(packageRoot,'Cloustra.exe'),hostRoot=join(packageRoot,'resources/host');
const soffice=option('--soffice')||process.env.BUTLER_SOFFICE_PATH||join(process.env.LOCALAPPDATA,'Programs/LibreOffice/program/soffice.exe');
assert.ok(existsSync(executablePath)&&existsSync(soffice),'Complete Windows package and LibreOffice are required');
const release=JSON.parse(readFileSync(join(hostRoot,'dist/server/release-info.json'),'utf8'));
const evidenceRoot=join(root,'.local/windows-verification');mkdirSync(evidenceRoot,{recursive:true});
const fixtureRoot=mkdtempSync(join(evidenceRoot,displayOnly?'office-display-':'office-package-'));secureDirectory(fixtureRoot);
const dataDir=join(fixtureRoot,'host-data'),profile=join(fixtureRoot,'desktop-profile'),home=join(fixtureRoot,'home');
for(const path of [dataDir,profile,home])secureDirectory(path);
const probe=createServer();await new Promise(done=>probe.listen(0,'127.0.0.1',done));const port=probe.address().port;await new Promise(done=>probe.close(done));
assert.notEqual(port,4327);
const origin=`http://127.0.0.1:${port}/`,documentBase='api/uw/codex/sessions/00000000-0000-4000-8000-00000000000f/documents';
const inherited=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^((MAC_)?BUTLER_|CODEX_|DSH_|DEEPSEEK_|OPENAI_|ANTHROPIC_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$|NODE_PATH$)/i.test(key)));
const env={...inherited,APPDATA:join(fixtureRoot,'roaming'),LOCALAPPDATA:join(fixtureRoot,'local'),HOME:home,USERPROFILE:home,CODEX_HOME:join(fixtureRoot,'codex'),BUTLER_DEV_DATA_DIR:dataDir,BUTLER_DEV_PORT:String(port),BUTLER_SOFFICE_PATH:soffice};
const until=async(check,label,timeout=60000)=>{const end=Date.now()+timeout;let last;while(Date.now()<end){try{const value=await check();if(value)return value;}catch(error){last=error;}await new Promise(done=>setTimeout(done,200));}throw Error(`${label} did not become ready${last?': '+last.message:''}`);};
const json=async path=>{const response=await fetch(new URL(path,origin),{signal:AbortSignal.timeout(5000)});if(!response.ok)throw Error(`${path}: HTTP ${response.status}`);return response.json();};
const execute=promisify(execFile),results={},pageErrors=[];
let app,workbench,shell,shellWindow,backendHealth;
const shellEvaluate=(callback,value)=>shell.evaluate(callback,value);
const inlineTabs=()=>workbench.locator('.workspace-toolbar #workbench-document-tabs .document-tab-strip:visible');
const closeTab=async title=>{
 const strip=inlineTabs();
 const header=await strip.count()?strip:shell.locator('body>header');
 await header.getByRole('button',{name:'关闭 '+title,exact:true}).click();
};
const captureVisibleEditor=async application=>{
 const captured=await shellWindow.evaluate(async(window,origin)=>{
  const children=window.contentView.children;
  const views=children.filter(view=>view.webContents&&!view.webContents.isDestroyed()).map(view=>({id:view.webContents.id,url:view.webContents.getURL(),visible:view.getVisible(),bounds:view.getBounds()}));
  const view=children.find(view=>view.webContents?.getURL().startsWith(origin)&&view.getVisible());
  return {windowVisible:window.isVisible(),windowMinimized:window.isMinimized(),contentSize:window.getContentSize(),views,editor:view?{id:view.webContents.id,bounds:view.getBounds(),visibility:await view.webContents.executeJavaScript('document.visibilityState'),png:Array.from((await view.webContents.capturePage()).toPNG())}:null};
 },origin);
 const {editor,...state}=captured;writeFileSync(join(fixtureRoot,application+'-view.json'),JSON.stringify({...state,editor:editor?{id:editor.id,bounds:editor.bounds,visibility:editor.visibility}:null},null,2));
 assert.ok(captured.windowVisible&&!captured.windowMinimized,'Application window must be visible and not minimized');
 assert.ok(editor,'Workbench must be an attached, visible WebContentsView');
 assert.equal(captured.views.filter(view=>view.visible&&view.url.startsWith(origin)).length,1);
 const headerBottom=await shellEvaluate(()=>document.querySelector('body>header').getBoundingClientRect().bottom);
 assert.equal(editor.visibility,'visible');assert.ok(editor.bounds.width>600&&editor.bounds.height>300);
 if(await inlineTabs().count()){
  const bar=await workbench.locator('.workspace-toolbar:visible').boundingBox();
  const content=await workbench.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true}).boundingBox();
  assert.ok(bar&&content&&bar.height>0&&content.y+1>=bar.y+bar.height,'Editor must sit below the inline document toolbar');
 }else assert.ok(headerBottom>0&&editor.bounds.y+1>=headerBottom,'Editor must sit below the native header');
 assert.ok(Math.abs(editor.bounds.y+editor.bounds.height-captured.contentSize[1])<=1,'Editor must reach the bottom of the window');
 writeFileSync(join(fixtureRoot,application+'-editor.png'),Buffer.from(editor.png));
};
try{
 app=await _electron.launch({executablePath,args:['--user-data-dir='+profile],env,timeout:30000});
 shell=await until(()=>app.windows().find(page=>page.url().split('?')[0].endsWith('/shell.html')),'native shell');
 shellWindow=await app.browserWindow(shell);
 assert.equal(resolve(await app.evaluate(({app})=>app.getPath('userData'))),resolve(profile));
 backendHealth=await until(()=>json('api/health'),'isolated backend');
 assert.equal(backendHealth.clientBuild,release.buildId);assert.ok(backendHealth.launchId);
 await until(async()=>{const status=await json('api/browser/chrome/status');return status.connected&&status.source==='native-browser';},'native desktop bridge');
 const processRecord=await until(()=>JSON.parse(readFileSync(join(dataDir,'server-process.json'),'utf8')),'backend process identity');
 assert.equal(resolve(processRecord.root).toLowerCase(),resolve(hostRoot).toLowerCase());assert.equal(processRecord.buildId,release.buildId);
 workbench=await until(()=>app.context().pages().find(page=>page.url().startsWith(origin)),'workbench target');
 workbench.setDefaultTimeout(30000);
 workbench.on('pageerror',error=>pageErrors.push(error.message));
 // Enter through the town map. An empty Codex project opens its own directory
 // and the previous search entry can disappear while the desktop initializes.
 const setup=workbench.getByRole('button',{name:/^(稍后设置|关闭就绪中心)$/}).first();
 await workbench.addLocatorHandler(setup,()=>setup.click(),{times:1});
 await workbench.goto(new URL('?town=1',origin).href);
 await workbench.getByRole('region',{name:'城镇地图',exact:true})
  .getByRole('button',{name:'进入 小镇集市',exact:true}).click({timeout:60000});
 for(const application of ['word','excel']){
  const word=application==='word',title=word?'Word 文档':'Excel 表格',name=word?'空白文档.docx':'空白表格.xlsx',text=word?'Windows 整包中文保存验证':'Windows 表格中文验证';
  await workbench.getByRole('button',{name:'打开'+title,exact:true}).click();
  const launcher=workbench.getByRole('main',{name:title+'开始页',exact:true});
  await launcher.getByRole('button',{name:'新建空白文件',exact:true}).click();
  const dialog=workbench.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true});
  const bounds=await until(()=>shellEvaluate(name=>{const tab=[...document.querySelectorAll('button[role="tab"]')].find(tab=>tab.title===name);const project=document.querySelector('#workspace-switcher');return tab&&project?{tab:tab.getBoundingClientRect().toJSON(),project:project.getBoundingClientRect().toJSON()}:null;},name),'native '+application+' tab');
  // The unified desktop mirrors inline tabs into the hidden shell for dirty-state reporting.
  const inline=await inlineTabs().count()===1;
  assert.equal(await shell.locator('body>header').isVisible(),!inline,'Only one document toolbar should be visible');
  const tabBounds=inline?await inlineTabs().getByRole('tab',{name,exact:true,selected:true}).boundingBox():bounds.tab;
  const projectBounds=inline?await workbench.locator('.workspace-toolbar .workspace-device').boundingBox():bounds.project;
  assert.ok(tabBounds&&projectBounds&&tabBounds.width>0&&tabBounds.y<200&&Math.abs(tabBounds.y-projectBounds.y)<30&&tabBounds.x>=projectBounds.x+projectBounds.width-2,'Document tab must sit beside the desktop workspace controls');
  const surface=workbench.frameLocator('iframe[title="Word 可视化编辑"]');
  if(word){
   await surface.locator('.docx-paragraph-fragment').first().click({position:{x:5,y:8},timeout:60000});
   await workbench.keyboard.insertText(text);await surface.getByText(text,{exact:true}).waitFor();
  }else{
   await workbench.getByRole('textbox',{name:'Sheet1 A1',exact:true}).fill(text);
   await workbench.getByRole('textbox',{name:'Sheet1 B1',exact:true}).fill('42');
   await workbench.getByRole('textbox',{name:'Sheet1 C1',exact:true}).fill('=B1*2');
  }
  if(displayOnly){
   await captureVisibleEditor(application);
   await closeTab(name);await dialog.getByRole('button',{name:'放弃修改并关闭',exact:true}).click();await dialog.waitFor({state:'detached'});await closeTab(title);
   results[application]={createdBlank:true,nativeHeaderTab:true,visibleEditor:true,viewCaptured:true};continue;
  }
  const doc=await until(async()=>{const list=await json(documentBase);return list.items.find(file=>file.name===name);},'new '+application+' document');
  assert.equal(doc.originalKind,word?'docx':'xlsx');
  await until(()=>shellEvaluate(name=>[...document.querySelectorAll('.document-tab')].some(tab=>tab.textContent.includes(name)&&tab.querySelector('.document-tab-dirty')),name),'native dirty marker');
  await closeTab(name);
  await dialog.getByRole('button',{name:'保存并退出',exact:true}).click();
  await dialog.waitFor({state:'detached',timeout:60000});
  await until(async()=>(await json(documentBase+'/'+doc.id)).revision===1,'saved '+application+' revision');
  await launcher.getByRole('button',{name:'刷新最近文档',exact:true}).click();
  await launcher.getByRole('button').filter({hasText:name}).click();
  if(word)await surface.getByText(text,{exact:true}).waitFor({timeout:60000});
  else{
   await until(async()=>await workbench.getByRole('textbox',{name:'Sheet1 A1',exact:true}).inputValue()===text,'saved Excel cell');
   assert.equal(await workbench.getByRole('textbox',{name:'Sheet1 B1',exact:true}).inputValue(),'42');
   assert.equal(await workbench.getByRole('textbox',{name:'Sheet1 C1',exact:true}).inputValue(),'=B1*2');
  }
  await captureVisibleEditor(application);
  const response=await fetch(new URL(documentBase+'/'+doc.id+'/native/download?revision=1',origin),{signal:AbortSignal.timeout(30000)});
  assert.equal(response.status,200);const saved=join(fixtureRoot,'saved-'+application+(word?'.docx':'.xlsx'));writeFileSync(saved,Buffer.from(await response.arrayBuffer()));
  const code=word?'from docx import Document\nimport json,sys\nprint(json.dumps({"text":"\\n".join(p.text for p in Document(sys.argv[1]).paragraphs)}))':'from openpyxl import load_workbook\nimport json,sys\ns=load_workbook(sys.argv[1]).active\nprint(json.dumps({"text":s["A1"].value,"number":s["B1"].value,"formula":s["C1"].value}))';
  const inspected=JSON.parse((await execute(join(hostRoot,'runtime/python/python.exe'),['-c',code,saved],{env,windowsHide:true,encoding:'utf8',timeout:30000})).stdout);
  assert.ok(inspected.text.includes(text));if(!word){assert.equal(inspected.number,42);assert.equal(inspected.formula,'=B1*2');}
  const screenshot=await shellWindow.evaluate(async window=>Array.from((await window.capturePage()).toPNG()));writeFileSync(join(fixtureRoot,application+'.png'),Buffer.from(screenshot));
  await closeTab(name);await dialog.waitFor({state:'detached'});
  await closeTab(title);
  results[application]={createdBlank:true,nativeHeaderTab:true,edited:true,savedBeforeClose:true,reopened:true,revision:1,pythonVerified:true};
 }
 assert.deepEqual(pageErrors,[]);
 const result={platform:'win32',packaged:true,validation:displayOnly?'display-only':'save-and-reopen',buildId:release.buildId,revision:release.revision,desktopVersion:await app.evaluate(({app})=>app.getVersion()),isolatedData:true,backendIdentity:true,...results,modelMessagesSent:false,verifiedAt:new Date().toISOString()};
 writeFileSync(join(fixtureRoot,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({...result,evidence:fixtureRoot}));
}catch(error){
 writeFileSync(join(fixtureRoot,'failure.json'),JSON.stringify({message:error.message,pageErrors,urls:app?.context().pages().map(page=>page.url())??[],results},null,2));
 if(workbench)try{writeFileSync(join(fixtureRoot,'failure-workbench.txt'),await workbench.locator('body').innerText({timeout:5000}));await workbench.screenshot({path:join(fixtureRoot,'failure-workbench.png'),timeout:5000});}catch{}
 if(shellWindow)try{const screenshot=await shellWindow.evaluate(async window=>Array.from((await window.capturePage()).toPNG()));writeFileSync(join(fixtureRoot,'failure.png'),Buffer.from(screenshot));}catch{}
 console.error('Office smoke evidence: '+fixtureRoot);throw error;
}finally{
 try{
  const record=join(dataDir,'server-process.json');
  if(existsSync(record)){
   const own=JSON.parse(readFileSync(record,'utf8'));
   assert.equal(resolve(own.root).toLowerCase(),resolve(hostRoot).toLowerCase());assert.equal(own.port,port);
   await execute(join(own.root,'runtime/node.exe'),[join(own.root,'scripts/lifecycle.mjs'),'stop'],{cwd:own.root,env,windowsHide:true,timeout:30000});
  }else if(backendHealth&&existsSync(join(dataDir,'server.pid'))){
   // The desktop can close during startup before lifecycle identity persistence.
   // Only stop the fixture when its recorded PID, executable, listener and launch
   // identity all agree; never use a process-name or port-wide termination.
   const ownPid=Number(readFileSync(join(dataDir,'server.pid'),'utf8').trim());assert.ok(Number.isSafeInteger(ownPid)&&ownPid>0);
   const command=`$p=Get-CimInstance Win32_Process -Filter 'ProcessId = ${ownPid}'; if($p){@{executable=$p.ExecutablePath;command=$p.CommandLine;listeners=@(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess)} | ConvertTo-Json -Compress}`;
   const observed=(await execute('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,encoding:'utf8',timeout:15000})).stdout.trim();
   if(observed){
    const own=JSON.parse(observed);assert.equal(resolve(own.executable).toLowerCase(),resolve(hostRoot,'runtime/node.exe').toLowerCase());assert.ok(own.command.toLowerCase().includes(resolve(hostRoot,'dist/server/server/index.js').toLowerCase()));assert.deepEqual(own.listeners,[ownPid]);
    const current=await json('api/health');assert.equal(current.clientBuild,release.buildId);assert.equal(current.launchId,backendHealth.launchId);
    const stopped=await fetch(new URL('api/host/shutdown',origin),{method:'POST',headers:{'X-Butler-Launch-Id':current.launchId},signal:AbortSignal.timeout(5000)});assert.equal(stopped.status,200);
    await until(async()=>{try{await json('api/health');return false;}catch{return true;}},'fixture shutdown',15000);
   }
  }
 }finally{if(app)await app.close().catch(()=>{});}
}
