import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {ScreenshotController} from '../screenshots.mjs';

function fixture(blocked){
 const handlers=new Map(),windows=[],copied=[],png=Buffer.from('original PNG bytes');
 const image={isEmpty:()=>false,toPNG:()=>png,getSize:()=>({width:800,height:600}),crop:rect=>({isEmpty:()=>false,getSize:()=>({width:rect.width,height:rect.height}),toPNG:()=>Buffer.from(JSON.stringify(rect))})};
 const contents={isDestroyed:()=>false,getURL:()=> 'https://example.test/',getTitle:()=>'<img onerror=alert(1)>',capturePage:async()=>image};
 const tab={view:{webContents:contents,getVisible:()=>true}},tabs={current:()=>tab};
 class Preview extends EventEmitter {
  constructor(options){super();this.options=options;this.webContents=new EventEmitter();Object.assign(this.webContents,{mainFrame:{url:''},isDestroyed:()=>!!this.destroyed,setWindowOpenHandler:fn=>this.popup=fn});windows.push(this);}
  async loadFile(file){this.webContents.mainFrame.url=pathToFileURL(file).href;}
  isDestroyed(){return !!this.destroyed;}
  show(){this.shown=true;}
  hide(){this.shown=false;}
  focus(){this.focused=true;}
  setFullScreen(value){this.fullscreen=value;}
  setAlwaysOnTop(value,level){this.alwaysOnTop={value,level};}
  setVisibleOnAllWorkspaces(value,options){this.allWorkspaces={value,options};}
  close(){this.destroy();}
  destroy(){this.destroyed=true;this.emit('closed');}
 }
 const dialog={showSaveDialog:async()=>({canceled:true})};
 const owner={visible:true,focused:true,minimized:false,isDestroyed:()=>false,isVisible(){return this.visible;},isFocused(){return this.focused;},isMinimized(){return this.minimized;},hide(){this.visible=false;this.focused=false;},show(){this.visible=true;this.focused=true;},showInactive(){this.visible=true;this.focused=false;}};
 const controller=new ScreenshotController({window:owner,tabs,blocked,BrowserWindow:Preview,ipc:{handle:(name,handler)=>handlers.set(name,handler),removeHandler:name=>handlers.delete(name)},dialog,writeClipboardPNG:async png=>{copied.push(png);},downloadsPath:()=>'/downloads',imageFromPNG:()=>image,wait:async()=>{}});
 const action=type=>{const sender=controller.preview.webContents;return handlers.get('screenshot:action')({sender,senderFrame:sender.mainFrame},type);};
 return {controller,contents,tab,tabs,handlers,windows,copied,png,image,dialog,action,owner};
}

test('an owner-only task login cannot be captured by page or desktop screenshot actions',async()=>{
 const f=fixture();
 f.tab.taskLogin=true;
 f.contents.capturePage=async()=>assert.fail('captured a private task');
 f.controller.desktopSources={displayAtPointer:()=>({id:42}),currentScreen:async()=>assert.fail('captured private screen')};
 assert.equal(f.controller.available,false);
 await assert.rejects(f.controller.open());
 await assert.rejects(f.controller.openSystem(),/登录页/);
 assert.equal(f.windows.length,0);
 f.controller.close();
});

test('visible page is captured once and preview copy retains original image without site bridge',async()=>{
 const f=fixture();await f.controller.open();
 const preview=f.windows[0];assert.equal(preview.shown,true);assert.equal(preview.options.webPreferences.sandbox,true);assert.equal(preview.options.webPreferences.nodeIntegration,false);
 assert.deepEqual(preview.popup({url:'https://other.test/'}),{action:'deny'});
 let prevented=false;preview.webContents.emit('will-navigate',{preventDefault:()=>prevented=true});assert.equal(prevented,true);
 const state=await f.action('state');assert.equal(state.title,'<img onerror=alert(1)>');assert.equal(state.width,800);assert.deepEqual(Buffer.from(state.dataURL.split(',')[1],'base64'),f.png);
 await f.action('copy');assert.deepEqual(f.copied[0],f.png);
 await f.controller.open();assert.equal(f.windows.length,1);assert.equal(preview.focused,true);
 const call=f.handlers.get('screenshot:action'),sender=preview.webContents;
 for(const event of [{sender:{},senderFrame:sender.mainFrame},{sender,senderFrame:{url:sender.mainFrame.url}}])await assert.rejects(call(event,'copy'),/Untrusted/);
 sender.mainFrame.url='https://example.test/';await assert.rejects(call({sender,senderFrame:sender.mainFrame},'copy'),/Untrusted/);
 f.controller.close();assert.equal(f.controller.capture,null);assert.equal(f.handlers.size,0);
});

test('system capture works without a tab, keeps the focused owner on screen, and positions the overlay on the native display',async()=>{
 const f=fixture(),bounds={x:-1920,y:0,width:1920,height:1080};f.tabs.current=()=>null;f.tabs.hidden=true;
 f.controller.desktopSources={displayAtPointer:()=>({id:42}),currentScreen:async display=>{assert.equal(display.id,42);assert.equal(f.owner.visible,true);return {image:f.image,title:'外部应用屏幕',bounds};}};
 assert.equal(f.controller.available,false);assert.equal(f.controller.systemAvailable,true);await f.controller.openSystem();
 for(const key of Object.keys(bounds))assert.equal(f.controller.preview.options[key],bounds[key]);
 if(process.platform==='linux')assert.equal(f.controller.preview.fullscreen,true);
 assert.equal(f.controller.preview.options.frame,false);assert.equal(f.controller.preview.alwaysOnTop.level,'screen-saver');
 const state=await f.action('state');assert.equal(state.overlay,true);assert.equal(state.system,true);assert.equal(state.selectAll,true);assert.equal(state.title,'外部应用屏幕');
 await f.action('close');assert.equal(f.owner.visible,true);assert.equal(f.owner.focused,true);f.controller.close();
});

test('copy waits for the clipboard commit and a rejected write leaves the crop available for retry',async()=>{
 const f=fixture();await f.controller.open();
 try{
  let rejectWrite;f.controller.writeClipboardPNG=()=>new Promise((_,reject)=>{rejectWrite=reject;});
  const rect={x:4,y:5,width:60,height:30},request={action:'copy',rect};
  let completed=false;const copying=f.action(request).then(value=>{completed=true;return value;});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(completed,false);
  rejectWrite(Error('clipboard busy'));assert.match((await copying).error,/无法复制/);
  assert.ok(f.controller.preview&&!f.controller.preview.isDestroyed());
  f.controller.writeClipboardPNG=async value=>{assert.deepEqual(JSON.parse(value.toString()),rect);};
  assert.match((await f.action(request)).message,/已复制/);
 }finally{f.controller.close();}
});

test('background global capture preserves owner visibility and native permission failure restores the app',async()=>{
 for(const visible of [false,true]){
  const f=fixture();f.owner.visible=visible;f.owner.focused=false;
  f.controller.desktopSources={displayAtPointer:()=>({id:1}),currentScreen:async()=>({image:f.image,title:'屏幕'}),clear(){}};
  await f.controller.openSystem();await f.action('close');assert.equal(f.owner.visible,visible);assert.equal(f.owner.focused,false);f.controller.close();
 }
 const f=fixture();f.controller.desktopSources={displayAtPointer:()=>({id:1}),currentScreen:async()=>{throw Error('屏幕录制权限被拒绝');},clear(){}};
 await assert.rejects(f.controller.openSystem(),/权限/);assert.equal(f.owner.visible,true);assert.equal(f.owner.focused,true);assert.equal(f.controller.capturing,false);assert.equal(f.windows.length,0);f.controller.close();
});

test('a late screen capture cannot reopen a closed controller',async()=>{
 const f=fixture();let complete,started;
 const pending=new Promise(resolve=>started=resolve);
 f.controller.desktopSources={displayAtPointer:()=>({id:1}),currentScreen:()=>new Promise(resolve=>{complete=resolve;started();})};
 const capture=f.controller.openSystem();await pending;f.controller.close();complete({image:f.image,title:'当前屏幕'});
 await capture;assert.equal(f.windows.length,0);assert.equal(f.controller.preview,null);
});

test('hidden pages are not captured; capture fences tab switches and navigation',async()=>{
 for(const change of [f=>f.tabs.hidden=true,f=>f.tab.view.getVisible=()=>false,f=>f.contents.isDestroyed=()=>true]){
  const f=fixture();change(f);assert.equal(f.controller.available,false);await assert.rejects(f.controller.open(),/显示/);assert.equal(f.windows.length,0);f.controller.close();
 }
 for(const change of [f=>f.tabs.current=()=>({}),f=>f.contents.getURL=()=> 'https://other.test/',f=>f.tabs.hidden=true]){
  const f=fixture();let release,calls=0;
  f.contents.capturePage=()=>{calls++;return new Promise(resolve=>release=resolve);};
  const capturing=f.controller.open();await f.controller.open();assert.equal(calls,1);change(f);release(f.image);
  await assert.rejects(capturing,/页面已变化/);assert.equal(f.windows.length,0);assert.equal(f.controller.capture,null);f.controller.close();
 }
 const f=fixture();let release;f.contents.capturePage=()=>new Promise(resolve=>release=resolve);const capturing=f.controller.open();f.controller.close();release(f.image);await capturing;assert.equal(f.windows.length,0);
});

test('save uses only the native picker path, preserves PNG bytes and keeps preview on cancel or failure',async()=>{
 const f=fixture(),dir=await mkdtemp(join(tmpdir(),'cloustra-screenshot-'));
 try{
  await f.controller.open();const preview=f.controller.preview;
  assert.deepEqual(await f.action('save'),{canceled:true});assert.deepEqual(await readdir(dir),[]);assert.equal(f.controller.preview,preview);
  const file=join(dir,'截图.png');let options;
  f.dialog.showSaveDialog=async(parent,value)=>{assert.equal(parent,preview);options=value;return {canceled:false,filePath:file};};
  await f.action('save');assert.deepEqual(await readFile(file),f.png);assert.ok(options.defaultPath.startsWith(join('/downloads','云舱截图-')));assert.deepEqual(options.filters,[{name:'PNG 图片',extensions:['png']}]);
  assert.match((await f.action({type:'save',filePath:'/outside.png'})).error,/不支持/);
  f.dialog.showSaveDialog=async()=>({canceled:false,filePath:join(dir,'missing','image.png')});assert.match((await f.action('save')).error,/保存失败/);assert.equal(f.controller.preview,preview);
  let release;f.dialog.showSaveDialog=()=>new Promise(resolve=>release=resolve);
  const saving=f.action('save');assert.match((await f.action('save')).error,/正在保存/);
  await f.action('close');release({canceled:false,filePath:join(dir,'closed.png')});assert.deepEqual(await saving,{canceled:true});assert.deepEqual(await readdir(dir),['截图.png']);
 }finally{f.controller.close();await rm(dir,{recursive:true,force:true});}
});

test('empty captures and failed preview loads can be retried without retaining screenshots',async()=>{
 const f=fixture();f.image.isEmpty=()=>true;await assert.rejects(f.controller.open(),/未能取得/);assert.equal(f.controller.capturing,false);
 f.image.isEmpty=()=>false;
 f.controller.BrowserWindow=class extends f.controller.BrowserWindow {async loadFile(){throw Error('load failed');}};
 await assert.rejects(f.controller.open(),/load failed/);assert.equal(f.controller.capture,null);assert.equal(f.windows[0].isDestroyed(),true);f.controller.close();
});

test('copy and save crop the same original pixel region, including high DPI captures',async()=>{
 const f=fixture(),dir=await mkdtemp(join(tmpdir(),'cloustra-crop-'));
 try{
  // Original NativeImage uses 800x600 DIPs; its PNG decodes at 1600x1200 pixels.
  f.controller.imageFromPNG=()=>({...f.image,getSize:()=>({width:1600,height:1200})});
  await f.controller.open();const rect={x:1000,y:700,width:400,height:250};
  await f.action({action:'copy',rect});
  assert.deepEqual(JSON.parse(f.copied[0].toString()),rect);
  const file=join(dir,'region.png');f.dialog.showSaveDialog=async()=>({canceled:false,filePath:file});
  await f.action({action:'save',rect});assert.deepEqual(await readFile(file),f.copied[0]);
  for(const invalid of [{x:-1,y:0,width:2,height:2},{x:0,y:0,width:0,height:2},{x:1599,y:0,width:2,height:2},{x:0,y:1199,width:2,height:2},{x:1.2,y:0,width:2,height:2},{x:NaN,y:0,width:2,height:2},{x:0,y:0,width:2,height:Infinity},null,[],{x:0,y:0,width:2,height:2,extra:1}]){
   assert.match((await f.action({action:'copy',rect:invalid})).error,/区域无效/);
  }
  assert.equal(f.copied.length,1,'invalid rectangles cannot copy the entire screenshot');
  assert.match((await f.action({action:'copy'})).error,/区域无效/);
 }finally{f.controller.close();await rm(dir,{recursive:true,force:true});}
});

test('keyring overlay and screenshot capture or preview are mutually exclusive',async()=>{
 let blocked=true;
 const f=fixture(()=>blocked);
 f.contents.capturePage=async()=>assert.fail('must not capture private view');
 f.controller.desktopSources={displayAtPointer:()=>({id:42}),currentScreen:async()=>assert.fail('must not capture screen')};
 assert.equal(f.controller.available,false);
 assert.equal(f.controller.systemAvailable,false);
 await assert.rejects(f.controller.open());
 await assert.rejects(f.controller.openSystem(),/密码串/);
 assert.equal(f.windows.length,0);
 blocked=false;
 f.contents.capturePage=async()=>{assert.equal(f.controller.opened,true);return f.image;};
 await f.controller.open();
 assert.equal(f.controller.opened,true);
 f.controller.preview.close();
 assert.equal(f.controller.opened,false);
 f.controller.close();
});
