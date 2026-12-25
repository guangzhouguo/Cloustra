import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import * as meeting from '../meeting-view.mjs';
const one={id:7,bounds:{x:0,y:0,width:1440,height:900}};
const two={id:22,bounds:{x:-1920,y:-40,width:1920,height:1080}};
const first='14141414-1111-4444-8888-111111111111',second='23232323-2222-4444-8888-222222222222';
function fixture(displays=[one,two],options={}){
 const windows=[];
 class BrowserWindow extends EventEmitter{
  constructor(options){super();this.options=options;windows.push(this);}
  setIgnoreMouseEvents(value){this.passthrough=value;}
  setAlwaysOnTop(value){this.onTop=value;}
  setVisibleOnAllWorkspaces(){}
  setContentProtection(){}
  setShape(rects){this.shape=rects;}
  setBounds(bounds){this.bounds=bounds;}
  showInactive(){this.shown=true;}
  isDestroyed(){return !!this.closed;}
  destroy(){this.closed=true;this.emit('closed');}
  async loadFile(){this.emit('ready-to-show');}
 }
 const screen=Object.assign(new EventEmitter(),{getAllDisplays:()=>displays});
 const wc=Object.assign(new EventEmitter(),{mainFrame:{},ipc:new EventEmitter(),getURL:()=> 'https://cloud.example/social/conferences/123456789',isDestroyed:()=>false});
 const outline=new meeting.MeetingOutline({screen,BrowserWindow,...options});
 outline.watch(wc,'https://cloud.example');
 const signal=(id,kind,frame=wc.mainFrame)=>wc.ipc.emit('meeting:share-changed',{sender:wc,senderFrame:frame},id,kind);
 return {wc,windows,outline,screen,signal};
}
test('marks only the chosen display, ignores input, and removes the frame on stop or crash',()=>{
 const {wc,windows,outline,screen,signal}=fixture();
 assert.equal(outline.useSystemPicker(),false);
 outline.selected(wc,{id:'screen:1:0',display_id:'22'});
 signal(first,'monitor',{});
 assert.equal(windows.length,0);
 signal(first,'monitor');
 const frame=windows[0];
 assert.deepEqual(frame.bounds,two.bounds);
 assert.equal(frame.options.focusable,false);
 assert.ok(frame.shown&&frame.onTop&&frame.passthrough);
 signal(first,'stopped');
 assert.ok(frame.closed);
 outline.selected(wc,{id:'screen:1:0',display_id:'7'});
 signal(second,'monitor');
 signal(first,'stopped');
 assert.deepEqual(windows[1].bounds,one.bounds);
 assert.ok(!windows[1].closed);
 wc.emit('render-process-gone');
 assert.ok(windows[1].closed);
 assert.equal(screen.listenerCount('display-metrics-changed'),0);
});
test('never guesses among displays, outlines a single system-picked monitor and cleans up on navigation',()=>{
 const f=fixture();
 f.signal(first,'monitor');
 assert.equal(f.windows.length,0);
 const {signal,windows,outline,wc}=fixture([one]);
 assert.equal(outline.useSystemPicker(),true);
 signal(first,'browser');
 assert.equal(windows.length,0);
 signal(second,'monitor');
 assert.deepEqual(windows[0].bounds,one.bounds);
 wc.emit('did-start-navigation',{},'https://cloud.example/',false,true);
 assert.ok(windows[0].closed);
});

test('on Linux the compositor sees only four short corners and unchanged display metrics do not redraw',()=>{
 const f=fixture([one],{platform:'linux'});
 f.signal(first,'monitor');
 const frame=f.windows[0];
 assert.equal(frame.shown,true);
 assert.ok(frame.shape?.length);
 const contains=(x,y)=>frame.shape.some(r=>x>=r.x&&x<r.x+r.width&&y>=r.y&&y<r.y+r.height);
 for(const x of [0,one.bounds.width-1])for(const y of [0,one.bounds.height-1])assert.ok(contains(x,y));
 assert.ok(contains(27,1)&&contains(1,27));
 assert.ok(!contains(35,1)&&!contains(1,35));
 assert.ok(!contains(700,1)&&!contains(700,898)&&!contains(1,450)&&!contains(1438,450));
 assert.ok(!contains(500,500));
 frame.setBounds=()=>assert.fail('unrelated display changes must not dirty an active overlay');
 f.screen.emit('display-metrics-changed',{},two,['workArea']);
 f.screen.emit('display-metrics-changed',{},one,['workArea']);
 f.signal(first,'monitor');
 assert.equal(f.windows.length,1);
 f.signal(first,'stopped');
 assert.equal(frame.closed,true);
});

test('a Mac with existing screen access uses the explicit source id, retaining the system picker without access',()=>{
 for(const [access,system] of [['granted',false],['not-determined',true],['denied',true]]){
  const {outline}=fixture([one],{platform:'darwin',systemPreferences:{getMediaAccessStatus:()=>access}});
  assert.equal(outline.useSystemPicker(),system);
 }
});

test('a Mac without enumeration permission can request the system chooser even with multiple displays',()=>{
 const {outline}=fixture([one,two],{platform:'darwin',systemPreferences:{getMediaAccessStatus:()=> 'denied'}});
 assert.equal(outline.useSystemPicker(),true);
});

test('a window or unknown source with no target ID never impersonates a full screen',()=>{
 const f=fixture([one],{platform:'darwin'});
 f.signal(first,'window');
 f.signal(second,'unknown');
 assert.equal(f.windows.length,0);
 f.signal(second,'monitor');
 assert.deepEqual(f.windows[0].bounds,one.bounds);
 f.wc.emit('destroyed');
 assert.equal(f.windows[0].closed,true);
});

test('uses the chosen native window, including an external display, and cleans up exactly once',()=>{
 const events=[];
 const f=fixture([one,two],{platform:'darwin',nativeOutline:(type,target)=>{
  events.push([type,target]);return ()=>events.push('close');
 }});
 f.outline.selected(f.wc,{id:'window:70123:0',display_id:'22'});
 f.signal(first,'window');
 f.signal(first,'window');
 assert.deepEqual(events,[['window',70123]]);
 assert.equal(f.windows.length,0);
 f.signal(first,'stopped');
 f.outline.selected(f.wc,{id:'screen:22:0',display_id:'22'});
 f.signal(second,'window'); // An explicit screen wins over a misleading track label.
 f.signal(first,'stopped');
 assert.deepEqual(events,[['window',70123],'close',['screen',22]]);
 f.wc.emit('render-process-gone');
 assert.equal(events.at(-1),'close');
 assert.equal(events.length,4);
});

test('a stale external monitor ID may resolve to a single screen, never to a guessed window',()=>{
 const f=fixture([two]);
 f.outline.selected(f.wc,{id:'screen:1:0',display_id:'999'});
 f.signal(first,'monitor');
 assert.deepEqual(f.windows[0].bounds,two.bounds);
 f.signal(first,'stopped');
 f.outline.selected(f.wc,{id:'window:0:0',display_id:'22'});
 f.signal(second,'window');
 assert.equal(f.windows.length,1);
});
test('a stale page cannot start an unprotected outline, but can still clear it',()=>{
 const sent=[],api={};
 const electron={ipcRenderer:Object.assign(new EventEmitter(),{send:(...args)=>sent.push(args)}),
  contextBridge:{exposeInMainWorld:(name,value)=>{api[name]=value;}}};
 const location=new URL('https://cloud.example/social/conferences/123456789');
 runInNewContext(readFileSync(new URL('../space-preload.cjs',import.meta.url),'utf8'),{
  location,require:()=>electron,process:{argv:['--cloustra-space-social-origin='+location.origin],isMainFrame:true},
 });
 const bridge=api.cloustraMeeting;
 assert.equal(bridge.cornerVersion,3);
 bridge.shareChanged(first,'monitor');
 bridge.shareChanged(first,'window',false);
 bridge.shareChanged(first,'window',true);
 bridge.shareChanged(first,'window',true,2); // old edge detector misses short corners
 assert.deepEqual(sent,[]);
 const issues=[];
 const detach=bridge.onOutlineIssue(value=>issues.push(value));
 bridge.shareChanged(first,'window',true,3);
 electron.ipcRenderer.emit('meeting:outline-unavailable',{},second,'unavailable');
 electron.ipcRenderer.emit('meeting:outline-unavailable',{},first,'unidentified');
 bridge.shareChanged(first,'stopped');
 detach();
 assert.deepEqual(issues,[undefined,undefined,'unidentified',undefined]);
 assert.deepEqual(sent,[['meeting:share-changed',first,'window'],['meeting:share-changed',first,'stopped']]);
});

test('a missing target or an unavailable native border is reported to the presenter only',()=>{
 const f=fixture([one],{platform:'darwin',nativeOutline(){throw Error('helper not found');}});
 const events=[];
 f.wc.send=(...args)=>events.push(args);
 f.signal(first,'window');
 f.outline.selected(f.wc,{id:'window:791:0',display_id:'7'});
 f.signal(second,'window');
 assert.deepEqual(events,[['meeting:outline-unavailable',first,'unidentified'],['meeting:outline-unavailable',second,'unavailable']]);
});

test('invalid window metadata cannot fall through to a display ID',()=>{
 const f=fixture([one],{platform:'darwin'});
 f.outline.selected(f.wc,{id:'window:abc:0',display_id:'7'});
 f.signal(first,'window');
 assert.equal(f.windows.length,0);
});

test('system picker binds the exact Mac display or window only while that publication is protected',()=>{
 const starts=[],stops=[],observers=[],notices=[];
 const f=fixture([one,two],{platform:'darwin',
  observePicker:callback=>{observers.push(callback);return ()=>stops.push('picker');},
  nativeOutline:(type,id)=>{starts.push([type,id]);return ()=>stops.push(id);}
 });
 const set=(id,active,frame=f.wc.mainFrame)=>f.wc.ipc.emit('meeting:picker-active',{sender:f.wc,senderFrame:frame},id,active);
 f.wc.send=(...args)=>notices.push(args);
 set(first,true,{});
 assert.equal(observers.length,0);
 set(first,true);
 observers[0]('screen:22');
 assert.equal(starts.length,0);
 f.signal(first,'window'); // Chromium reports window even for Mi Monitor.
 set(first,false);
 assert.deepEqual(starts,[['screen',22]]);
 assert.deepEqual(notices.at(-1),['meeting:outline-surface',first,'monitor']);
 observers[0]('window:78864');
 assert.deepEqual(starts.at(-1),['window',78864]);
 assert.deepEqual(stops,[22]);
 f.signal(first,'stopped');
 assert.ok(stops.includes('picker')&&stops.includes(78864));
 set(second,true);
 f.signal(first,'monitor'); // A delayed IPC cannot replace a pending selection.
 observers[0]('screen:7');
 f.signal(second,'window');
 assert.equal(starts.length,2);
 observers[1]('window:55');
 assert.deepEqual(starts.at(-1),['window',55]);
 observers[1]('unsupported');
 assert.ok(stops.includes(55));
 assert.deepEqual(notices.at(-1),['meeting:outline-unavailable',second,'unidentified']);
 f.wc.emit('render-process-gone');
 observers[1]('screen:7');
 assert.equal(starts.length,3);
});

test('cancelled Mac pickers cannot leave a target behind for another share',()=>{
 const observers=[],closed=[];
 const f=fixture([one],{platform:'darwin',observePicker:cb=>{observers.push(cb);return ()=>closed.push(true);}});
 const picker=(id,active)=>f.wc.ipc.emit('meeting:picker-active',{sender:f.wc,senderFrame:f.wc.mainFrame},id,active);
 picker(first,true);observers[0]('screen:7');picker(first,false);
 assert.equal(closed.length,1);
 picker(second,true);observers[0]('screen:7');
 f.signal(second,'window');
 assert.equal(f.windows.length,0);
 f.signal(second,'stopped');
 assert.equal(closed.length,2);
});
