import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {pathToFileURL} from 'node:url';
import {DesktopScreenshotFrame} from '../desktop-screenshot-frame.mjs';

function fixture(){
 const handlers={},windows=[],source={id:'window:7:0'},decoded=[];
 const session={setDisplayMediaRequestHandler:value=>handlers.display=value,setPermissionCheckHandler:value=>handlers.check=value,setPermissionRequestHandler:value=>handlers.permission=value};
 class Window {
  constructor(options){this.options=options;windows.push(this);this.webContents=new EventEmitter();Object.assign(this.webContents,{mainFrame:{url:''},setWindowOpenHandler:fn=>this.popup=fn,executeJavaScript:async(code,userGesture)=>{
   assert.equal(code,'window.captureDesktopFrame()');assert.equal(userGesture,true);
   const frame=this.webContents.mainFrame;
   for(const request of [{frame:{url:frame.url},videoRequested:true,audioRequested:false},{frame,videoRequested:true,audioRequested:true},{frame,videoRequested:false,audioRequested:false}])handlers.display(request,value=>assert.equal(value,null));
   handlers.display({frame,videoRequested:true,audioRequested:false},value=>assert.equal(value.video,source));
   assert.equal(handlers.check(this.webContents,'display-capture'),true);assert.equal(handlers.check(this.webContents,'media'),false);assert.equal(handlers.check({},'display-capture'),false);
   return 'data:image/png;base64,cGl4ZWxz';
  }});}
  async loadFile(file){this.webContents.mainFrame.url=pathToFileURL(file).href;}
  isDestroyed(){return !!this.destroyed;}
  destroy(){this.destroyed=true;}
 }
 const broker=new DesktopScreenshotFrame({BrowserWindow:Window,session:{fromPartition:name=>{assert.equal(name,'cloustra-private-screenshot-frame');return session;}},imageFromPNG:bytes=>{decoded.push(bytes);return {isEmpty:()=>false};},timeoutMs:10});
 return {broker,source,handlers,windows,decoded};
}
test('a dedicated hidden renderer captures only its authorized video source and closes all access afterward',async()=>{
 const f=fixture();await f.broker.capture(f.source);assert.equal(f.decoded[0].toString(),'pixels');assert.equal(f.windows[0].options.show,false);assert.equal(f.windows[0].options.webPreferences.sandbox,true);assert.equal(f.windows[0].options.webPreferences.nodeIntegration,false);assert.equal(f.windows[0].destroyed,true);assert.equal(f.handlers.display,null);assert.equal(f.handlers.check({},'display-capture'),false);
});
test('failed or timed out desktop frames release their native window and can be retried',async()=>{
 const f=fixture(),Original=f.broker.BrowserWindow;
 f.broker.BrowserWindow=class extends Original {constructor(options){super(options);this.webContents.executeJavaScript=()=>new Promise(()=>{});}};
 await assert.rejects(f.broker.capture(f.source),/无法读取/);assert.equal(f.windows[0].destroyed,true);assert.equal(f.handlers.display,null);assert.equal(f.broker.active,null);
 f.broker.BrowserWindow=Original;await f.broker.capture(f.source);f.broker.close();await assert.rejects(f.broker.capture(f.source),/正在处理/);
});
