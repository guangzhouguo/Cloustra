import {_electron} from 'playwright-core';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {release as windowsVersion} from 'node:os';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const packaged=process.argv.find(value=>value.startsWith('--app-dir='))?.slice('--app-dir='.length);
const executablePath=packaged?join(resolve(packaged),'Cloustra.exe'):join(root,'native/desktop/node_modules/electron/dist/electron.exe');
if(process.platform!=='win32'||!existsSync(executablePath))throw Error('Windows desktop executable is required');
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;
const args=packaged?[]:[join(root,'native/desktop/windows-bootstrap.mjs'),'--cloustra-host-root='+root,'--cloustra-host-node='+process.execPath];
const fixture=createServer((_req,res)=>{res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});res.end('<!doctype html><html><head><title>Windows browser fixture</title></head><body><h1>Windows 原站浏览验证</h1><input aria-label="Fixture text"><script>window.fixtureReady=true</script></body></html>');});
await new Promise(done=>fixture.listen(0,'127.0.0.1',done));
const app=await _electron.launch({executablePath,args,env,timeout:30000});
const delay=ms=>new Promise(done=>setTimeout(done,ms));
try{
 let workspace;
 for(let attempt=0;attempt<45;attempt++){
  const pages=await app.evaluate(async({webContents})=>Promise.all(webContents.getAllWebContents().filter(w=>w.getURL().startsWith('http://127.0.0.1:4327/')).map(async w=>({id:w.id,url:w.getURL(),text:await w.executeJavaScript('document.body.innerText')}))));
  workspace=pages.find(page=>page.text.length>80&&!page.text.includes('正在打开 云舱')&&!page.text.includes('正在加载页面'));
  if(workspace)break;await delay(1000);
 }
 if(!workspace)throw Error('Windows workspace did not finish loading');
 const output=join(root,'.local/windows-verification');mkdirSync(output,{recursive:true});
 const image=await app.evaluate(async({BrowserWindow})=>Array.from((await BrowserWindow.getAllWindows()[0].capturePage()).toPNG()));writeFileSync(join(output,'desktop.png'),Buffer.from(image));
 const workspaceImage=await app.evaluate(async({webContents},id)=>Array.from((await webContents.fromId(id).capturePage()).toPNG()),workspace.id);writeFileSync(join(output,'workspace.png'),Buffer.from(workspaceImage));
 const port=fixture.address().port;
 await app.evaluate(async({BrowserWindow},url)=>BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(`window.butlerBrowser.action(${JSON.stringify({type:'navigate',value:url})})`),`http://127.0.0.1:${port}/`);
 let browser=false;
 for(let attempt=0;attempt<20;attempt++){
  browser=await app.evaluate(async({webContents},url)=>{const page=webContents.getAllWebContents().find(w=>w.getURL()===url);return !!page&&await page.executeJavaScript('window.fixtureReady===true&&document.querySelector("h1").textContent==="Windows 原站浏览验证"');},`http://127.0.0.1:${port}/`);
  if(browser)break;await delay(250);
 }
 if(!browser)throw Error('Bundled Chromium did not render the original fixture');
 const evidence={platform:process.platform,windows:windowsVersion(),packaged:!!packaged,workspace:true,bundledChromium:true,verifiedAt:new Date().toISOString()};
 writeFileSync(join(output,packaged?'packaged-smoke.json':'source-smoke.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));
}finally{
 await app.evaluate(({app})=>app.quit()).catch(()=>{});fixture.close();
 // Electron's process-exit event and the Playwright pipe can race on Windows.
 // A bounded harness exit does not stop the independently owned backend.
 setTimeout(()=>process.exit(process.exitCode??0),1000).unref();
}
