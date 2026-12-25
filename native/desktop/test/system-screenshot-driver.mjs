import {app,BrowserWindow,clipboard,dialog,nativeImage,globalShortcut} from 'electron';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeFile,mkdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createDesktopApp} from '../app.mjs';
import {SCREENSHOT_SHORTCUT} from '../desktop-screenshot-sources.mjs';
import {readCompletedCrop} from './screenshot-test-display.mjs';

assert.equal(process.env.DISPLAY,process.env.CLOUSTRA_TEST_ISOLATED_DISPLAY,'test must never capture the user desktop');
assert.notEqual(process.env.DISPLAY,process.env.CLOUSTRA_TEST_PARENT_DISPLAY);
const profile=process.argv[2];app.disableHardwareAcceleration();app.commandLine.appendSwitch('ozone-platform','x11');app.setPath('userData',join(profile,'electron'));app.on('window-all-closed',()=>{});
const until=async(check,label)=>{for(let n=0;n<240;n++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,30));}throw Error('Timeout: '+label);};
async function main(){
 const server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><title>Own page must not be captured</title><body style="background:#00ff00">Cloustra page</body>');});
 server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port+'/';
 const foreign=spawn('python3',[fileURLToPath(new URL('./desktop-screen-fixture.py',import.meta.url))],{stdio:['pipe','pipe','pipe'],env:process.env});
 let ready=false,foreignErrors='',browser;
 createInterface({input:foreign.stdout}).on('line',line=>{try{ready ||= !!JSON.parse(line).ready;}catch{}});foreign.stderr.on('data',data=>foreignErrors+=data);
 const originalSave=dialog.showSaveDialog,timer=setTimeout(()=>app.exit(2),35000);
 try{
  await until(()=>ready,'foreign X11 app ready '+foreignErrors);await app.whenReady();
  browser=await createDesktopApp({profile,host:{homeURL:origin,start:async()=>{},stop:async()=>{}},visible:false,restore:false,exposeControl:false,screenshotShortcuts:true});
  assert.equal(globalShortcut.isRegistered(SCREENSHOT_SHORTCUT),true);

  dialog.showSaveDialog=async()=>assert.fail('pasting the screenshot must not require a saved file');
  const preview=()=>BrowserWindow.getAllWindows().find(window=>window!==browser.window&&window.webContents.getURL().endsWith('/screenshot.html'));
  const readyPreview=async()=>{await until(async()=>{const window=preview();return !!window&&await window.webContents.executeJavaScript('!document.getElementById("all").disabled');},'desktop crop UI');return preview();};
  const pixel=(image,x,y)=>{const size=image.getSize(),offset=(y*size.width+x)*4;return [...image.toBitmap().subarray(offset,offset+3)];};
  const color=(actual,expected,message)=>assert.ok(actual.every((value,index)=>Math.abs(value-expected[index])<=2),message+': '+actual.join(','));
  foreign.stdin.write('key\n');const overlay=await readyPreview(),evaluate=code=>overlay.webContents.executeJavaScript(code);
  const state=await evaluate('window.cloustraScreenshot.action("state")'),image=nativeImage.createFromDataURL(state.dataURL),size=image.getSize();
  assert.equal(state.system,true);assert.equal(state.selectAll,true);assert.equal(state.overlay,true);assert.equal(overlay.isVisible(),true);assert.equal(browser.window.isVisible(),false);
  color(pixel(image,0,0),[134,79,18],'the captured image is the desktop, not the Cloustra page');
  color(pixel(image,200,200),[56,44,212],'the image contains pixels of a separate application');
  const bounds=await evaluate('(()=>{const r=document.getElementById("selection-surface").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};})()');
  const from={x:Math.round(bounds.x+200/size.width*bounds.width),y:Math.round(bounds.y+200/size.height*bounds.height)},to={x:Math.round(bounds.x+300/size.width*bounds.width),y:Math.round(bounds.y+280/size.height*bounds.height)};
  overlay.webContents.sendInputEvent({type:'mouseMove',...from});
  overlay.webContents.sendInputEvent({type:'mouseDown',...from,button:'left',clickCount:1});
  await until(()=>evaluate('document.getElementById("selection").hidden && document.getElementById("copy").disabled'),'desktop drag started');
  overlay.webContents.sendInputEvent({type:'mouseMove',...to,modifiers:['leftButtonDown']});
  await until(()=>evaluate('!document.getElementById("selection").hidden && document.getElementById("selection").dataset.full==="false"'),'desktop drag rendered');
  overlay.webContents.sendInputEvent({type:'mouseUp',...to,button:'left',clickCount:1});
  let crop;
  await until(async()=>{crop=await evaluate(`(${readCompletedCrop})()`);return crop;},'desktop crop completed');
  for(const [key,target] of Object.entries({x:200,y:200,width:100,height:80})){
   assert.ok(Math.abs(crop[key]-target)<=1,`unexpected desktop crop ${key}: ${crop[key]}`);
  }
  await evaluate('document.getElementById("copy").click();true');await until(()=>evaluate('document.getElementById("status").textContent.includes("复制")'),'copy result');
  const status=await evaluate('document.getElementById("status").textContent');
  assert.match(status,/已复制/);
  const png=(await clipboard.read()).find(item=>item.types.includes('image/png'));
  assert.ok(png,'the system clipboard must offer a PNG');
  const copied=nativeImage.createFromBuffer(Buffer.from(await (await png.getType('image/png')).arrayBuffer()));
  assert.deepEqual(copied.getSize(),{width:crop.width,height:crop.height});
  color(pixel(copied,0,0),[56,44,212],'copied foreign app region');assert.ok(copied.getSize().width<size.width);
  await mkdir('.local/screenshot-tests',{recursive:true});await writeFile('.local/screenshot-tests/system-overlay.png',(await overlay.webContents.capturePage()).toPNG());
  overlay.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});await until(()=>overlay.isDestroyed(),'overlay closed');assert.equal(browser.window.isVisible(),false);
  browser.window.setContentBounds({x:120,y:100,width:800,height:540});browser.window.show();browser.window.focus();
  const receiver=browser.tabs.current().view.webContents;
  async function pasteImage(){
   await receiver.executeJavaScript(`(()=>{
    const input=document.createElement('textarea');document.body.append(input);input.focus();
    window.pastedScreenshot=new Promise(resolve=>input.addEventListener('paste',async event=>{
     const [file]=event.clipboardData.files;
     if(!file){resolve(null);return;}
     const bitmap=await createImageBitmap(file);
     resolve({type:file.type,width:bitmap.width,height:bitmap.height});bitmap.close();
    },{once:true}));
   })()`);
   receiver.focus();receiver.paste();
   return receiver.executeJavaScript('window.pastedScreenshot');
  }
  assert.deepEqual(await pasteImage(),{type:'image/png',...copied.getSize()},'the cropped image pastes after the preview closes');
  await browser.window.webContents.executeJavaScript(`new Promise(resolve=>{
   const marker=document.createElement('div');
   marker.style.cssText='position:fixed;left:0;top:0;width:40px;height:40px;background:rgb(42,186,105);z-index:9999';
   document.body.append(marker);requestAnimationFrame(()=>requestAnimationFrame(resolve));
  })`);
  const ownerBounds=browser.window.getContentBounds();
  await browser.window.webContents.executeJavaScript('window.butlerBrowser.action({type:"screenshot"})');
  const ownShot=await readyPreview(),ownState=await ownShot.webContents.executeJavaScript('window.cloustraScreenshot.action("state")');
  assert.equal(browser.window.isVisible(),true);
  color(pixel(nativeImage.createFromDataURL(ownState.dataURL),ownerBounds.x+20,ownerBounds.y+20),[105,186,42],'the currently visible Cloustra window remains in its own screenshot');
  await ownShot.webContents.executeJavaScript('document.getElementById("done").click();true');
  await until(()=>ownShot.isDestroyed(),'copy and close completed');
  assert.deepEqual(await pasteImage(),{type:'image/png',width:size.width,height:size.height},'Done replaces the earlier crop with the complete screen');
  await browser.close();browser=null;assert.equal(globalShortcut.isRegistered(SCREENSHOT_SHORTCUT),false);
  console.log(JSON.stringify({systemScreenshotChecksPassed:true,externalApplication:true,globalShortcut:true,desktopPixels:true,regionPNG:true,visibleOwner:true,pasteAfterClose:true}));
 }catch(error){console.error(error.stack+'\n'+foreignErrors);process.exitCode=1;}
 finally{
  clearTimeout(timer);dialog.showSaveDialog=originalSave;await browser?.close();foreign.stdin.end('quit\n');if(foreign.exitCode===null)await once(foreign,'exit');server.closeAllConnections();await new Promise(resolve=>server.close(resolve));app.exit(process.exitCode??0);
 }
}
void main().catch(error=>{console.error(error.stack);app.exit(1);});
