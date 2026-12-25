import {randomUUID} from 'node:crypto';
/** Narrowly extends only the isolated account surface, never website/host sessions. */
export function meetingNetworkAllowed(value,origin){try{const url=new URL(value),base=new URL(origin);if(url.host!==base.host)return false;if(url.protocol==='wss:')return /^\/api\/account\/meetings\/media\/rtc(?:\/v1)?$/.test(url.pathname);return url.protocol==='https:'&&(url.pathname==='/api/account/meetings'||url.pathname.startsWith('/api/account/meetings/'));}catch{return false;}}
export function configureMeetingPermissions({ses,origin,contents,confirm=async()=>false,chooseCapture=async()=>null,outline}){
 const grants=new WeakMap();
 // Electron can serialize a security origin as a root URL, including its final slash.
 const matchesOrigin=value=>value===origin||value===origin+'/';
 const currentSocial=wc=>{
  if(!wc||wc!==contents()||wc.isDestroyed())return false;
  try{const url=new URL(wc.getURL());return url.origin===origin&&url.pathname.startsWith('/social/');}catch{return false;}
 };
 const trusted=(wc,details)=>{try{return currentSocial(wc)&&details?.isMainFrame===true&&new URL(details.requestingUrl).origin===origin;}catch{return false;}};
 ses.setPermissionCheckHandler((wc,permission,requestingOrigin,details)=>trusted(wc,details)&&permission==='media'&&matchesOrigin(requestingOrigin)&&grants.get(wc)?.has(details.mediaType)===true);
 ses.setPermissionRequestHandler((wc,permission,callback,details)=>{
  if(!trusted(wc,details))return callback(false);
  if(permission==='display-capture')return callback(true); // Always followed by the explicit system/fallback picker.
  const types=details.mediaTypes;if(permission!=='media'||!Array.isArray(types)||!types.length||types.some(t=>!['audio','video'].includes(t)))return callback(false);
  void confirm(types).then(allowed=>{
   if(!trusted(wc,details))return callback(false);
   if(allowed){
    const current=grants.get(wc)??new Set();
    for(const type of types)current.add(type);
    grants.set(wc,current);
   }
   callback(!!allowed);
  }).catch(()=>callback(false));
 });
 const capture=(request,callback)=>{
  const wc=contents(),frame=request.frame;
  const ownsFrame=()=>currentSocial(wc)&&frame&&frame===wc.mainFrame;
  if(!request.userGesture||!request.videoRequested||!matchesOrigin(request.securityOrigin)||!ownsFrame())return callback(null);
  const meetingUrl=wc.getURL();
  // Electron can reject getDisplayMedia before wc.send reaches the preload.
  // Only failures need a receipt. Never delay opening the chooser or granting a source.
  const reject=result=>{
   if(!wc.ipc||!wc.send)return callback(null);
   const id=randomUUID();
   const received=(event,request)=>{
    if(request===id&&event.sender===wc&&event.senderFrame===frame)finish();
   };
   let done=false;
   const finish=()=>{
    if(done)return;
    done=true;
    clearTimeout(timer);
    wc.ipc.off('meeting:picker-received',received);
    callback(null);
   };
   // Bound cleanup when the frame disappears or has an older preload.
   const timer=setTimeout(finish,400);
   wc.ipc.on('meeting:picker-received',received);
   try{wc.send('meeting:picker-result',result,id);}catch{finish();}
  };
  const valid=()=>ownsFrame()&&wc.getURL()===meetingUrl;
  void chooseCapture(wc,valid).then(source=>{
   if(!valid())return callback(null);
   if(!source)return reject('cancelled');
   outline?.selected(wc,source);
   callback({video:source});
  },error=>{
   if(!valid())return callback(null);
   reject(error?.code==='NO_CAPTURE_SOURCES'?'empty':'unavailable');
   // Never auto-open a second picker or select a source. Only a new user
   // gesture may use the OS chooser if application enumeration failed.
   if(outline?.platform==='darwin'&&valid())install(true);
  });
 };
 const install=useSystemPicker=>ses.setDisplayMediaRequestHandler?.(capture,{useSystemPicker});
 install(outline?.useSystemPicker()??true);
}

// Capture IDs come exclusively from Electron's trusted chooser. A display
// ID is never sufficient to identify a particular shared window.
export class MeetingOutline {
 #choices=new WeakMap();
 constructor({screen,BrowserWindow,systemPreferences,platform=process.platform,nativeOutline,observePicker}){
  this.nativeOutline=nativeOutline;
  this.observePicker=observePicker;
  this.systemPreferences=systemPreferences;
  this.platform=platform;
  this.screen=screen;
  this.BrowserWindow=BrowserWindow;
 }
 useSystemPicker(){
  // Electron 45's macOS picker supplies a placeholder window ID even for
  // monitors. Prefer actual source IDs when the OS already allows enumeration.
  if(this.platform==='darwin'&&this.systemPreferences){
   try{return this.systemPreferences.getMediaAccessStatus('screen')!=='granted';}
   catch{return true;}
  }
  return this.screen.getAllDisplays().length===1;
 }
 selected(wc,source){
  const sourceId=String(source.id??'');
  if(sourceId.startsWith('window:')){
   this.#choices.set(wc,{type:'window',id:Number(/^window:([0-9]+):/.exec(sourceId)?.[1])});
  }else{
   this.#choices.set(wc,{type:'screen',id:source.display_id||/^screen:([0-9]+):/.exec(sourceId)?.[1]});
  }
 }
 watch(wc,origin){
  let current,picker;
  const clearPicker=()=>{
   const old=picker;
   picker=undefined;
   old?.dispose?.();
  };
  const clear=()=>{
   this.#choices.delete(wc);
   clearPicker();
   current?.close();
   current=undefined;
  };
  wc.once('destroyed',clear);
  wc.on('render-process-gone',clear);
  wc.on('did-start-navigation',(event,_url,inPage,main)=>{
   if((event.isMainFrame??main)&&!(event.isSameDocument??inPage))clear();
  });
  const trusted=(event,id)=>!wc.isDestroyed()&&event.sender===wc&&event.senderFrame===wc.mainFrame&&
   typeof id==='string'&&/^[a-f0-9-]{36}$/i.test(id);
  const inMeeting=()=>{
   const url=new URL(wc.getURL());
   return url.origin===origin&&/^\/social\/(?:conferences(?:\/[0-9]{9})?\/?|meet\/[a-f0-9-]{36}\/?)?$/i.test(url.pathname);
  };
  const draw=(id,kind,choice)=>{
   current?.close();
   const frame={id,kind,close:()=>{}};
   current=frame;
   const unavailable=(reason='unavailable')=>{
    if(current===frame&&!wc.isDestroyed())wc.send?.('meeting:outline-unavailable',id,reason);
   };
   if(choice?.type==='unsupported'||(!choice&&kind!=='monitor'))return unavailable('unidentified');
   try{
    if(choice?.type==='window'){
     if(!Number.isSafeInteger(choice.id)||choice.id<=0||choice.id>0xffffffff)return unavailable('unidentified');
     if(!this.nativeOutline)return unavailable();
     frame.close=this.nativeOutline('window',choice.id,unavailable);
     wc.send?.('meeting:outline-surface',id,'window');
     return;
    }
    const displays=this.screen.getAllDisplays();
    const display=displays.find(d=>String(d.id)===choice?.id)??(!choice?.system&&displays.length===1?displays[0]:undefined);
    if(!display)return unavailable('unidentified');
    frame.close=this.nativeOutline?this.nativeOutline('screen',display.id,unavailable):this.show(display);
    if(this.nativeOutline)wc.send?.('meeting:outline-surface',id,'monitor');
   }catch{unavailable();}
  };
  // The macOS system chooser bypasses Electron's display-media handler.
  // Only a protected publication may draw, never the picker notification itself.
  wc.ipc.on('meeting:picker-active',(event,id,active)=>{
   if(!this.observePicker||!trusted(event,id)||!inMeeting())return;
   if(active===false){
    if(picker?.id===id&&current?.id!==id)clearPicker();
    return;
   }
   if(active!==true||current||picker?.id===id)return;
   clearPicker();
   const request={id};
   picker=request;
   try{
    request.dispose=this.observePicker(value=>{
     if(picker!==request||wc.isDestroyed()||!inMeeting()||request.value===value)return;
     request.value=value;
     const match=/^(screen|window):([1-9][0-9]*)$/.exec(value);
     request.choice=match?{type:match[1],id:match[1]==='screen'?match[2]:Number(match[2]),system:true}:{type:'unsupported'};
     if(current?.id===id)draw(id,current.kind,request.choice);
    });
   }catch{clearPicker();}
  });
  wc.ipc.on('meeting:share-changed',(event,id,kind)=>{
   if(!trusted(event,id))return;
   if(kind==='stopped'){
    if(current?.id===id)clear();
    return;
   }
   if(!inMeeting()||!['monitor','window','unknown'].includes(kind))return;
   if(picker&&picker.id!==id)return;
   const choice=this.#choices.get(wc);
   this.#choices.delete(wc);
   if(current?.id===id&&current.kind===kind&&!choice)return;
   if(choice||picker?.id!==id)clearPicker();
   draw(id,kind,choice??picker?.choice);
  });
 }
 show(display){
  const frame=new this.BrowserWindow({
   ...display.bounds,show:false,transparent:true,frame:false,focusable:false,roundedCorners:false,
   resizable:false,movable:false,hasShadow:false,skipTaskbar:true,enableLargerThanScreen:true,
   webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false},
  });
  const close=()=>{if(!frame.isDestroyed())frame.destroy();};
  let lastBounds;
  const position=()=>{
   const target=this.screen.getAllDisplays().find(d=>d.id===display.id);
   if(!target)return close();
   const {x,y,width,height}=target.bounds;
   if(lastBounds&&lastBounds.x===x&&lastBounds.y===y&&lastBounds.width===width&&lastBounds.height===height)return;
   frame.setBounds(target.bounds);
   lastBounds={x,y,width,height};
   if(this.platform==='linux'&&frame.setShape){
    // Match the local L marks. Keep the compositor off the rest of the desktop.
    const arm=Math.ceil(Math.min(28,Math.min(width,height)*0.05)),edge=Math.min(arm,3);
    const strips=[];
    for(const right of [false,true])for(const bottom of [false,true]){
     strips.push({x:right?width-arm:0,y:bottom?height-edge:0,width:arm,height:edge},
      {x:right?width-edge:0,y:bottom?height-arm:0,width:edge,height:arm});
    }
    try{frame.setShape(strips);}catch{/* Compositors without shaped windows keep the transparent fallback. */}
    frame.setIgnoreMouseEvents(true);
   }
  };
  const events=['display-removed','display-metrics-changed'];
  frame.once('closed',()=>{for(const event of events)this.screen.off(event,position);});
  try{
   frame.setIgnoreMouseEvents(true);
   frame.setAlwaysOnTop(true,'screen-saver');
   if(process.platform==='darwin')frame.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true});
   if(this.platform!=='linux')frame.setContentProtection(true);
   for(const event of events)this.screen.on(event,position);
   frame.once('ready-to-show',()=>{
    if(frame.isDestroyed())return;
    position();
    if(!frame.isDestroyed())frame.showInactive();
   });
   void frame.loadFile(import.meta.dirname+'/meeting-outline.html').catch(close);
  }catch{close();}
  return close;
 }
}
