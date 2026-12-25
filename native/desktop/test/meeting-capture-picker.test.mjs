import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {pathToFileURL} from 'node:url';
import test from 'node:test';
import {MeetingCapturePicker} from '../meeting-capture-picker.mjs';

const image={isEmpty:()=>false,toJPEG:()=>Buffer.from('fixture'),resize:()=>({toDataURL:()=> 'data:image/png;base64,aWNvbg=='})};
const screen={id:'screen:18:0',display_id:'42',name:'Entire screen',thumbnail:image};
const app={id:'window:18:0',name:'Workspace',thumbnail:image,appIcon:image};

function fixture(sources=[app,screen],options={}){
 const children=[],calls=[],sent=[];
 let valid=true,view;
 const owner=Object.assign(new EventEmitter(),{isDestroyed(){return !!this.closed;},focus(){assert.ok(!this.closed);this.focused=true;}});
 const window=Object.assign(new EventEmitter(),{
  isDestroyed:()=>false,isFocused:()=>true,size:[1280,800],getContentSize(){return this.size;},
  contentView:{children,addChildView:v=>children.push(v),removeChildView:v=>children.splice(children.indexOf(v),1)},
 });
 class WebContentsView{
  constructor(config){
   view=this;this.config=config;
   this.webContents=Object.assign(new EventEmitter(),{
    ipc:new EventEmitter(),isDestroyed(){return !!this.closed;},close(){this.closed=true;this.emit('destroyed');},
    setWindowOpenHandler(fn){this.open=fn;},focus(){this.focused=true;},
    async loadFile(file){this.mainFrame={url:pathToFileURL(file).href};if(options.fail)throw Error('unavailable');},
    send:(name,state)=>sent.push({name,state}),
   });
  }
  setBackgroundColor(value){this.background=value;}
  setBounds(bounds){this.bounds=bounds;}
 }
 const picker=new MeetingCapturePicker({window,WebContentsView,screen:{getPrimaryDisplay:()=>({id:42})},
  desktopCapturer:{async getSources(params){calls.push(params);return sources;}},
  appearance:()=>({language:options.language??'zh-CN',dark:!!options.dark})});
 const choose=()=>picker.choose(owner,()=>valid);
 const finish=(index,overrides={})=>{
  const sender=view.webContents;
  sender.ipc.emit('meeting-picker:finish',{sender,senderFrame:sender.mainFrame,...overrides},index);
 };
 return {window,owner,calls,choose,finish,children,sent,picker,get view(){return view;},invalidate(){valid=false;picker.refresh();}};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('places the primary screen first and returns the exact original source only on confirmation',async()=>{
 const external={...screen,id:'screen:9:0',display_id:'12'};
 const f=fixture([app,external,screen,{...app,id:'window:7:1'}]);
 const pending=f.choose();await tick();
 assert.equal(await f.choose(),null);
 assert.equal(f.calls.length,1);
 assert.deepEqual(f.calls[0].types,['screen','window']);
 assert.ok(f.calls[0].fetchWindowIcons&&f.calls[0].thumbnailSize.width>0);
 const [{name,state}]=f.sent;
 assert.equal(name,'meeting-picker:show');
 assert.equal(state.selected,0);
 assert.deepEqual(state.sources.map(item=>item.name),['整个屏幕 1（主屏）','整个屏幕 2','Workspace','Workspace']);
 assert.deepEqual(Object.keys(state.sources[0]).sort(),['icon','name','screen','thumbnail']);
 assert.match(state.sources[0].thumbnail,/^data:image\/jpeg;base64,/);
 assert.match(state.sources[2].icon,/^data:image\/png;base64,/);
 f.finish(0);
 assert.equal(await pending,screen);
 assert.equal(f.children.length,0);assert.ok(f.view.webContents.closed&&f.owner.focused);
 const retry=f.choose();await tick();f.finish(2);
 assert.equal(await retry,app);
});

test('keeps the source list inside the local picker and rejects another sender or frame',async()=>{
 const f=fixture();const pending=f.choose();await tick();
 const wc=f.view.webContents,preferences=f.view.config.webPreferences;
 assert.ok(preferences.sandbox&&preferences.contextIsolation&&preferences.webSecurity&&!preferences.nodeIntegration);
 assert.match(preferences.partition,/^cloustra-meeting-picker$/);
 assert.equal(wc.open().action,'deny');
 assert.ok(wc.focused);
 assert.equal(f.sent[0].state.sources[0].name,'整个屏幕');
 f.finish(0,{sender:f.owner});
 f.finish(0,{senderFrame:{url:wc.mainFrame.url}});
 wc.mainFrame.url='https://different.example/';f.finish(0);
 assert.equal(f.children.length,1);
 f.invalidate();
 assert.equal(await pending,null);
 assert.equal(f.children.length,0);
 assert.equal(wc.ipc.listenerCount('meeting-picker:finish'),0);
 assert.equal(f.owner.listenerCount('did-start-navigation'),0);
});

test('a window-only portal needs a choice and tolerates missing images and unnamed windows',async()=>{
 const only={id:'window:1:0',name:'',thumbnail:{isEmpty:()=>true}};
 const f=fixture([only],{language:'en',dark:true});
 const pending=f.choose();await tick();
 assert.deepEqual(f.sent[0].state,{language:'en',dark:true,selected:-1,sources:[{screen:false,name:'Untitled window',thumbnail:'',icon:''}]});
 f.finish(null);assert.equal(await pending,null);
 const retry=f.choose();await tick();f.finish(0);assert.equal(await retry,only);
});

test('cancels on navigation, owner loss or picker crash, and releases resize listeners',async()=>{
 for(const event of ['navigation','hide','destroyed','render-process-gone']){
  const f=fixture();
  const pending=f.choose();await tick();
  f.window.size=[840,600];f.window.emit('resize');
  assert.deepEqual(f.view.bounds,{x:0,y:0,width:840,height:600});
  if(event==='navigation')f.owner.emit('did-start-navigation',{isMainFrame:true});
  if(event==='hide')f.window.emit('hide');
  if(event==='destroyed'){f.owner.closed=true;f.owner.emit('destroyed');}
  if(event==='render-process-gone')f.view.webContents.emit(event);
  assert.equal(await pending,null);
  assert.equal(f.children.length,0);
  assert.equal(f.window.listenerCount('resize'),0);
 }
});

test('never falls back to the default screen after an invalid reply, failed load or revoked request',async()=>{
 for(const index of [-1,2,0.5,'0',undefined]){
  const f=fixture();const pending=f.choose();await tick();f.finish(index);
  assert.equal(await pending,null);
 }
 const failed=fixture([screen],{fail:true});
 await assert.rejects(failed.choose(),/Unable to open screen picker/);
 assert.ok(failed.view.webContents.closed);assert.equal(failed.children.length,0);
 const stale=fixture();const pending=stale.choose();stale.invalidate();
 assert.equal(await pending,null);assert.equal(stale.sent.length,0);
});

test('distinguishes an empty sheet and unavailable sources from cancelling a valid choice',async()=>{
 const f=fixture([]);
 const pending=f.choose();await tick();
 assert.deepEqual(f.sent[0].state.sources,[]);
 f.finish(null);
 await assert.rejects(pending,{code:'NO_CAPTURE_SOURCES'});
 assert.equal(f.children.length,0);
 f.picker.desktopCapturer.getSources=async()=>{throw Error('Enumeration unavailable');};
 await assert.rejects(f.choose(),/Enumeration unavailable/);
 assert.equal(f.sent.length,1);
 assert.equal(f.picker.active,undefined);
});
