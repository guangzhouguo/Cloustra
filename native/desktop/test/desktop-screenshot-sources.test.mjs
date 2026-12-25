import test from 'node:test';
import assert from 'node:assert/strict';
import {DesktopScreenshotSources,bindScreenshotShortcut,SCREENSHOT_SHORTCUT} from '../desktop-screenshot-sources.mjs';

const image=(width=800,height=600)=>({isEmpty:()=>false,getSize:()=>({width,height}),toDataURL:()=> 'data:image/png;base64,fixture',resize(){return this;}});
function fixture(options={}){
 const calls=[],displays=[{id:11,label:'左屏',bounds:{x:-1920,y:0,width:1920,height:1080},size:{width:1920,height:1080},scaleFactor:1},{id:22,label:'高分屏',bounds:{x:0,y:0,width:1280,height:800},size:{width:1280,height:800},scaleFactor:2}];
 let values=[{id:'screen:8:0',display_id:'22',name:'Screen 1',thumbnail:image(2560,1600)},{id:'screen:2:0',display_id:'11',name:'Screen 2',thumbnail:image(1920,1080)}],status='granted';
 const source=new DesktopScreenshotSources({desktopCapturer:{getSources:async value=>{calls.push(value);return values;}},screen:{getAllDisplays:()=>displays,getCursorScreenPoint:()=>({x:-100,y:100}),getDisplayNearestPoint:()=>displays[0]},systemPreferences:{getMediaAccessStatus:()=>status},platform:'linux',environment:{},...options});
 return {source,calls,displays,setValues:value=>values=value,setStatus:value=>status=value};
}
test('native display IDs, scale factors and negative desktop coordinates select the correct monitor',async()=>{
 const f=fixture(),result=await f.source.currentScreen(f.source.displayAtPointer());
 assert.equal(result.title,'左屏');assert.deepEqual(result.bounds,f.displays[0].bounds);assert.deepEqual(f.calls[0],{types:['screen'],thumbnailSize:{width:1920,height:1080},fetchWindowIcons:false});
});
test('an unlabeled screen is accepted only for a single matching monitor; other monitors and windows are never substituted',async()=>{
 const f=fixture(),display=f.displays[0];
 const unnamed={id:'screen:0:0',display_id:'',name:'Screen',thumbnail:image()};
 f.setValues([unnamed]);await assert.rejects(f.source.currentScreen(display),/未能识别/);
 f.displays.pop();assert.deepEqual((await f.source.currentScreen(display)).bounds,display.bounds);
 for(const source of [{...unnamed,display_id:'22'},{...unnamed,id:'window:7:0'}]){
  f.setValues([source]);await assert.rejects(f.source.currentScreen(display),/未能识别/);
 }
});
test('capture respects system permission and requests only a screen',async()=>{
 const f=fixture({platform:'darwin'}),display=f.displays[0];f.setStatus('denied');
 await assert.rejects(f.source.currentScreen(display),{code:'SCREEN_PERMISSION'});assert.equal(f.calls.length,0);
 f.setStatus('not-determined');await assert.rejects(f.source.currentScreen(display),{code:'SCREEN_PERMISSION'});
 f.setStatus('granted');assert.ok((await f.source.currentScreen(display)).image);
 assert.ok(f.calls.every(call=>call.types.length===1&&call.types[0]==='screen'));
});
test('global shortcut handles invocation, collision and cleanup without unregistering other bindings',async()=>{
 const calls=[];let callback,ran=0;const globalShortcut={register:(key,fn)=>{calls.push(['register',key]);callback=fn;return true;},unregister:key=>calls.push(['unregister',key])};
 const binding=bindScreenshotShortcut({globalShortcut,run:async()=>ran++});assert.equal(binding.registered,true);callback();await new Promise(resolve=>setImmediate(resolve));assert.equal(ran,1);binding.close();binding.close();assert.equal(binding.registered,false);assert.deepEqual(calls,[['register',SCREENSHOT_SHORTCUT],['unregister',SCREENSHOT_SHORTCUT]]);
 const blocked=bindScreenshotShortcut({globalShortcut:{register:()=>false,unregister:()=>assert.fail('must not unregister another app')},run:()=>{}});assert.equal(blocked.registered,false);blocked.close();
});
