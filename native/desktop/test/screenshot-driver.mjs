// Development fixture only; screenshot IPC is exercised through the real shell and preview.
import {app,BrowserWindow,clipboard,dialog,Menu,nativeImage} from 'electron';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {createDesktopApp} from '../app.mjs';

const profile=process.argv[2];app.disableHardwareAcceleration();app.setPath('userData',join(profile,'electron'));app.on('window-all-closed',()=>{});
// Color management can round a CSS color by one level on a physical display.
function assertColor(actual,expected,description){
 const channels=[...actual.subarray(0,3)];
 assert.ok(expected.every((value,index)=>Math.abs(channels[index]-value)<=1),description+' ('+channels.join(', ')+')');
}
async function main(){
 const server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><style>body{margin:0;background:#124f86;color:white;font:24px sans-serif}h1{padding:36px;margin:0}input{margin:36px}#red-marker{position:absolute;left:100px;top:150px;width:200px;height:100px;background:#d42c38}</style><title>Screenshot fixture</title><h1>云舱截图测试</h1><input id="draft" value="未保存的草稿"><div id="red-marker"></div>');});
 server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port+'/';
 const saveDialog=dialog.showSaveDialog,write=clipboard.write;
 let browser,copied,canceled=true,failSave=false;
 const file=join(profile,'截图.png'),timer=setTimeout(()=>app.exit(2),30000);
 const until=async(check,label)=>{for(let n=0;n<200;n++){if(await check())return;await new Promise(done=>setTimeout(done,30));}throw Error('Timeout: '+label);};
 const previewWindow=()=>BrowserWindow.getAllWindows().find(window=>window!==browser.window&&window.webContents.getURL().endsWith('/screenshot.html'));
 try{
  await app.whenReady();browser=await createDesktopApp({profile,host:{homeURL:origin,start:async()=>{},stop:async()=>{}},visible:false,restore:false,exposeControl:false});
  browser.window.show();
  await until(()=>!!browser.tabs.current()?.view?.getVisible(),'visible workbench');
  const contents=browser.tabs.current().view.webContents;
  await until(()=>contents.getTitle()==='Screenshot fixture','fixture loaded');
  await contents.executeJavaScript('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))');
  await until(async()=>{try{return !(await contents.capturePage()).isEmpty();}catch{return false;}},'first rendered fixture frame');
  await contents.executeJavaScript('window.screenshotToken=42;document.getElementById("draft").value="保留这份草稿";true');
  const shell=code=>browser.window.webContents.executeJavaScript(code);
  await until(()=>shell('!document.getElementById("screenshot").disabled'),'toolbar ready');
  await shell('window.butlerBrowser.action({type:"screenshot-page"})');
  await until(async()=>{const preview=previewWindow();return !!preview&&await preview.webContents.executeJavaScript('!document.getElementById("all").disabled');},'preview loaded');
  const preview=previewWindow(),evaluate=code=>preview.webContents.executeJavaScript(code),state=await evaluate('window.cloustraScreenshot.action("state")');
  const image=nativeImage.createFromDataURL(state.dataURL),size=image.getSize();assert.ok(size.width>500&&size.height>200);
  const pixel=image.toBitmap();assertColor(pixel,[134,79,18],'captured original blue page pixels');
  const png=Buffer.from(state.dataURL.split(',')[1],'base64');
  clipboard.write=async ([item])=>{
   assert.deepEqual(item.types,['image/png']);
   const bytes=await (await item.getType('image/png')).arrayBuffer();
   copied=Buffer.from(bytes);
  };
  await evaluate('document.getElementById("all").click();true');
  await evaluate('document.getElementById("copy").click();true');await until(()=>!!copied,'copy invoked');assert.deepEqual(copied,png);
  await evaluate('document.getElementById("reset").click();true');
  const ratio=size.width/await contents.executeJavaScript('innerWidth'),wanted={x:130*ratio,y:170*ratio,width:80*ratio,height:40*ratio};
  const bounds=await evaluate('(()=>{const r=document.getElementById("selection-surface").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};})()');
  const point=(x,y)=>({x:Math.round(bounds.x+x/size.width*bounds.width),y:Math.round(bounds.y+y/size.height*bounds.height)}),from=point(wanted.x,wanted.y),to=point(wanted.x+wanted.width,wanted.y+wanted.height);
  for(const event of [{type:'mouseMove',...from},{type:'mouseDown',...from,button:'left',clickCount:1},{type:'mouseMove',...to},{type:'mouseUp',...to,button:'left',clickCount:1}])preview.webContents.sendInputEvent(event);
  await until(()=>evaluate('!document.getElementById("copy").disabled'),'region selected');
  const rect=await evaluate('Object.fromEntries(["x","y","width","height"].map(key=>[key,Number(document.getElementById("selection").dataset[key])]))');
  copied=null;await evaluate('document.getElementById("copy").click();true');await until(()=>!!copied,'cropped copy invoked');
  const croppedPNG=copied,cropped=nativeImage.createFromBuffer(croppedPNG);
  assert.deepEqual(cropped.getSize(),{width:rect.width,height:rect.height});assert.ok(rect.width<size.width&&rect.height<size.height);
  assertColor(cropped.toBitmap(),[56,44,212],'scaled selection crops the red marker at the original pixel position');
  dialog.showSaveDialog=async(parent,options)=>{assert.equal(parent,preview);assert.deepEqual(options.filters,[{name:'PNG 图片',extensions:['png']}]);return {canceled,filePath:failSave?join(profile,'missing','image.png'):file};};
  await evaluate('document.getElementById("save").click();true');await until(()=>evaluate('document.getElementById("status").textContent.includes("已取消保存")'),'cancel displayed');
  canceled=false;failSave=true;await evaluate('document.getElementById("save").click();true');await until(()=>evaluate('document.getElementById("status").textContent.includes("保存失败")'),'save failure is retryable');
  failSave=false;await evaluate('document.getElementById("save").click();true');await until(()=>evaluate('document.getElementById("status").textContent.startsWith("已保存到 ")'),'save completed');assert.deepEqual(await readFile(file),croppedPNG);
  assert.equal(await contents.executeJavaScript('window.screenshotToken'),42);assert.equal(await contents.executeJavaScript('document.getElementById("draft").value'),'保留这份草稿');assert.equal(await contents.executeJavaScript('typeof window.cloustraScreenshot'),'undefined');
  await mkdir('.local/screenshot-tests',{recursive:true});await writeFile('.local/screenshot-tests/preview.png',(await preview.webContents.capturePage()).toPNG());
  preview.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});await until(()=>preview.isDestroyed(),'preview closed');assert.equal(browser.tabs.current().view.webContents,contents);assert.equal(browser.tabs.current().view.getVisible(),true);
  const tools=Menu.getApplicationMenu().items.find(item=>item.label==='工具').submenu.items;
  assert.deepEqual(tools.map(item=>item.label),['网页密码','截取当前屏幕']);
  assert.equal(tools.find(item=>item.label==='截取当前屏幕').accelerator,'CmdOrCtrl+Shift+S');
  console.log(JSON.stringify({screenshotChecksPassed:true,engine:process.versions.electron,originalPixels:true,regionPixels:true,copy:true,pngSaved:true,cancel:true,retry:true,pagePreserved:true,menu:true}));
 }catch(error){
  console.error(error.stack);
  for(const window of BrowserWindow.getAllWindows())console.error(JSON.stringify({url:window.webContents.getURL(),state:await window.webContents.executeJavaScript('({message:document.getElementById("message")?.textContent,status:document.getElementById("status")?.textContent,source:document.getElementById("source")?.textContent,bridge:typeof window.cloustraScreenshot})').catch(()=>null)}));
  process.exitCode=1;
 }
 finally{
  clearTimeout(timer);dialog.showSaveDialog=saveDialog;clipboard.write=write;await browser?.close();server.closeAllConnections();await new Promise(done=>server.close(done));app.exit(process.exitCode??0);
 }
}
void main().catch(error=>{console.error(error.stack);app.exit(1);});
