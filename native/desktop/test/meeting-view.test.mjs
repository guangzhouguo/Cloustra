import test from 'node:test';
import {EventEmitter} from 'node:events';
import assert from 'node:assert/strict';
import {configureMeetingPermissions,meetingNetworkAllowed} from '../meeting-view.mjs';
function fixture(pick=async()=>({id:'screen:fixture',name:'Fixture screen'})){
 let request,check,capture,opts,confirm=0,choose=0;
 const wc={mainFrame:{},getURL:()=> 'https://cloud.example/social/',isDestroyed:()=>false};
 const ses={setPermissionRequestHandler:fn=>request=fn,setPermissionCheckHandler:fn=>check=fn,setDisplayMediaRequestHandler:(fn,o)=>{capture=fn;opts=o;}};
 configureMeetingPermissions({ses,origin:'https://cloud.example',contents:()=>wc,
  confirm:async()=>{confirm++;return true;},chooseCapture:()=>{choose++;return pick();}});
 return {wc,request:(w,p,d)=>new Promise(r=>request(w,p,r,d)),check:(...a)=>check(...a),capture:req=>new Promise(r=>capture(req,r)),opts:()=>opts,confirm:()=>confirm,choose:()=>choose};
}
test('admits only same-origin room signaling and meeting APIs to the account view',()=>{for(const url of ['https://cloud.example/api/account/meetings','https://cloud.example/api/account/meetings/capabilities','https://cloud.example/api/account/meetings/media/rtc/v1/validate','wss://cloud.example/api/account/meetings/media/rtc/v1'])assert.equal(meetingNetworkAllowed(url,'https://cloud.example'),true);for(const url of ['https://evil.example/api/account/meetings','wss://cloud.example/api/account/meetings/admin','https://cloud.example/api/account/meetingsXYZ','https://cloud.example/computers/secret'])assert.equal(meetingNetworkAllowed(url,'https://cloud.example'),false);});
test('prompts for main-frame meeting capture and rejects foreign frames and unrelated capabilities',async()=>{const f=fixture(),details={isMainFrame:true,requestingUrl:f.wc.getURL(),mediaTypes:['audio']};assert.equal(await f.request(f.wc,'media',details),true);assert.equal(f.confirm(),1);assert.equal(f.check(f.wc,'media','https://cloud.example',{...details,mediaType:'audio'}),true);assert.equal(await f.request(f.wc,'media',{...details,isMainFrame:false}),false);assert.equal(await f.request(f.wc,'media',{...details,requestingUrl:'https://evil.example/'}),false);assert.equal(await f.request(f.wc,'fileSystem',details),false);assert.equal(f.check(f.wc,'media','https://cloud.example',{...details,mediaType:'video'}),false);});
test('requires a current main-frame user gesture for fallback screen selection and keeps the system picker',async()=>{const f=fixture();assert.equal(f.opts().useSystemPicker,true);const req={frame:f.wc.mainFrame,securityOrigin:'https://cloud.example',userGesture:true,videoRequested:true};assert.equal(await f.capture({...req,userGesture:false}),null);assert.equal(await f.capture({...req,frame:{}}),null);assert.deepEqual(await f.capture(req),{video:{id:'screen:fixture',name:'Fixture screen'}});assert.equal(f.choose(),1);});
test('recognizes Electron’s serialized origin and only shares the chosen source in the original meeting',async()=>{
 let select;
 const f=fixture(()=>new Promise(resolve=>{select=resolve;}));
 f.wc.getURL=()=> 'https://cloud.example/social/conferences/123456789';
 const request={frame:f.wc.mainFrame,securityOrigin:'https://cloud.example/',userGesture:true,videoRequested:true};
 for(const securityOrigin of ['https://elsewhere.example/','http://cloud.example/','https://cloud.example:8080/','https://cloud.example/social/']){
  assert.equal(await f.capture({...request,securityOrigin}),null);
 }
 assert.equal(f.choose(),0);
 const cancelled=f.capture(request);select(null);assert.equal(await cancelled,null);
 const source={id:'window:fixture',name:'Fixture window'};
 const retry=f.capture(request);select(source);assert.deepEqual(await retry,{video:source});
 const stale=f.capture(request);f.wc.getURL=()=> 'https://cloud.example/social/conferences/987654321';
 select(source);assert.equal(await stale,null);
});

test('binds border selection only to an approved source on the live frame',async()=>{
 const f=fixture(),chosen=[];
 const ses={setPermissionCheckHandler(){},setPermissionRequestHandler(){},setDisplayMediaRequestHandler(fn,options){this.capture=fn;this.options=options;}};
 const source={id:'screen:22:0',display_id:'22'};
 configureMeetingPermissions({ses,origin:'https://cloud.example',contents:()=>f.wc,chooseCapture:async()=>source,
  outline:{useSystemPicker:()=>false,selected:(...args)=>chosen.push(args)}});
 const request={frame:f.wc.mainFrame,securityOrigin:'https://cloud.example',userGesture:true,videoRequested:true};
 assert.equal(await new Promise(done=>ses.capture({...request,userGesture:false},done)),null);
 assert.equal(chosen.length,0);
 assert.deepEqual(await new Promise(done=>ses.capture(request,done)),{video:source});
 assert.deepEqual(chosen,[[f.wc,source]]);
 assert.equal(ses.options.useSystemPicker,false);
});

test('failed enumeration switches the next Mac gesture to the system picker, cancellation does not',async()=>{
 const f=fixture(),ses={setPermissionCheckHandler(){},setPermissionRequestHandler(){},
  setDisplayMediaRequestHandler(fn,settings){this.capture=fn;this.system=settings.useSystemPicker;}};
 let cancel=true;
 configureMeetingPermissions({ses,origin:'https://cloud.example',contents:()=>f.wc,
  outline:{platform:'darwin',useSystemPicker:()=>false},chooseCapture:async()=>{if(cancel)return null;throw Error('enumeration unavailable');}});
 const req={frame:f.wc.mainFrame,securityOrigin:'https://cloud.example/',userGesture:true,videoRequested:true};
 const pick=()=>new Promise(done=>ses.capture(req,done));
 assert.equal(await pick(),null);
 assert.equal(ses.system,false);
 cancel=false;
 assert.equal(await pick(),null);
 assert.equal(ses.system,true);
});

test('picker failure reaches this frame before Electron rejects capture, exactly once',async()=>{
 const f=fixture(async()=>{throw Error('no sources');});
 const wc=f.wc;
 wc.ipc=new EventEmitter();
 let packet;
 wc.send=(...args)=>{packet=args;};
 let settled=false;
 const pick=f.capture({frame:wc.mainFrame,securityOrigin:'https://cloud.example',userGesture:true,videoRequested:true})
  .then(value=>{settled=true;return value;});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(settled,false);
 const [channel,reason,request]=packet;
 assert.equal(channel,'meeting:picker-result');
 assert.equal(reason,'unavailable');
 assert.ok(request);
 const ack=(frame,id)=>wc.ipc.emit('meeting:picker-received',{sender:wc,senderFrame:frame},id);
 ack({},request);
 ack(wc.mainFrame,'stale');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(settled,false);
 ack(wc.mainFrame,request);
 assert.equal(await pick,null);
 assert.equal(wc.ipc.listenerCount('meeting:picker-received'),0);
});

test('picker cancellation completes even if its renderer closes or cannot receive IPC',async()=>{
 const f=fixture(async()=>null);
 f.wc.ipc=new EventEmitter();
 f.wc.send=()=>{throw Error('closed');};
 assert.equal(await f.capture({frame:f.wc.mainFrame,securityOrigin:'https://cloud.example',userGesture:true,videoRequested:true}),null);
 assert.equal(f.wc.ipc.listenerCount('meeting:picker-received'),0);
});

test('a missing picker receipt cannot keep capture pending',async()=>{
 const f=fixture(async()=>null);
 f.wc.ipc=new EventEmitter();
 f.wc.send=()=>{};
 assert.equal(await f.capture({frame:f.wc.mainFrame,securityOrigin:'https://cloud.example',userGesture:true,videoRequested:true}),null);
 assert.equal(f.wc.ipc.listenerCount('meeting:picker-received'),0);
});
