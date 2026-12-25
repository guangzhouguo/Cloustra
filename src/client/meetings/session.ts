import {protectPresenterCorners} from './presenter-corners';
import {MeetingRequestError} from './request';
import {getBrowser,Room,RoomEvent,Track,VideoPreset,type LocalVideoTrack,type RemoteTrack,type RemoteTrackPublication} from 'livekit-client';
import {SCREEN_SHARE_ATTRIBUTE,SCREEN_START_TIMEOUT_MS,type MeetingJoin} from '../../shared/meetings';
export interface MeetingSessionState {phase:'idle'|'joining'|'connected'|'reconnecting'|'rejoin-required';room?:Room;error:string;audioBlocked:boolean;micEnabled:boolean;cameraEnabled:boolean;screenSharing:boolean;sharePending?:boolean;remoteSharing?:boolean;revision:number}
const idle:MeetingSessionState={phase:'idle',error:'',audioBlocked:false,micEnabled:false,cameraEnabled:false,screenSharing:false,sharePending:false,revision:0};
// Budget the two cameras separately from a screen. Dynacast can pause unused layers.
const camera=new VideoPreset(640,360,360_000,20);
const cameraLayers=[new VideoPreset(320,180,120_000,15)];
// The default half-size layer turns a shared 1080p document into a 540p thumbnail.
const screenLayers=[new VideoPreset(1280,720,1_200_000,10,'medium')];
const screenProfiles={
 '1080p':{resolution:undefined,maxBitrate:5_000_000},
 '1440p':{resolution:{width:2560,height:1440,frameRate:15},maxBitrate:8_000_000},
 '2160p':{resolution:{width:3840,height:2160,frameRate:15},maxBitrate:12_000_000},
};
export type ScreenProfile=keyof typeof screenProfiles;
export function supportsScreenProfiles(){
 const browser=getBrowser();
 // Preserve LiveKit's workaround for Safari 17 and iOS display capture.
 return browser?.name!=='Safari' && browser?.os!=='iOS';
}
type ScreenControl=(shareId:string,enabled:boolean)=>Promise<void>;
async function releaseGrant(control:ScreenControl,id:string){
 // Only releases are idempotent. One lost stop would otherwise hold up other
 // presenters. Never retry a rejected request or repeat a capture/start action.
 try{await control(id,false);}
 catch(error){
  if(error instanceof TypeError||error instanceof Error&&error.name==='TimeoutError')
   await control(id,false).catch(()=>{});
 }
}
// The desktop shell resolves the display locally. No pixels, window names or bounds cross IPC.
function signalPicker(id:string,active:boolean){
 const api=(globalThis as {cloustraMeeting?:{pickerActive?:(id:string,active:boolean)=>void}}).cloustraMeeting;
 try{api?.pickerActive?.(id,active);}catch{/* The desktop view may already be closed. */}
}
function signalDesktop(id:string,surface:string){
 const api=(globalThis as {cloustraMeeting?:{cornerVersion?:number;shareChanged(id:string,surface:string,protectedCorners:boolean,version?:number):void}}).cloustraMeeting;
 try{
  if(api?.cornerVersion===3)api.shareChanged(id,surface,true,3);
  else api?.shareChanged(id,surface,true);
 }catch{/* The desktop view can close while a track stops. */}
}
const legacyScreenName='cloustra-pregranted-screen';
const busyScreen='已有参会者正在共享屏幕。';
// The grant ID and publish permissions can reach LiveKit in separate updates,
// including when a previous presenter hands the screen back immediately.
function waitForGrant(room:Room,id:string){
 return new Promise<void>((resolve,reject)=>{
  const done=(ok:boolean)=>{
   clearTimeout(timer);
   room.off(RoomEvent.ParticipantAttributesChanged,check).off(RoomEvent.ParticipantPermissionsChanged,check).off(RoomEvent.Disconnected,disconnected);
   if(ok)resolve();else reject(Error('未能确认屏幕共享权限。'));
  };
  const disconnected=()=>done(false);
  const check=()=>{
   const {attributes,permissions}=room.localParticipant;
   if(attributes[SCREEN_SHARE_ATTRIBUTE]!==id||!permissions?.canPublish)return;
   const sources=permissions.canPublishSources;
   if(!sources.length||sources.includes(Track.sourceToProto(Track.Source.ScreenShare)))done(true);
  };
  const timer=setTimeout(disconnected,5000);
  room.on(RoomEvent.ParticipantAttributesChanged,check).on(RoomEvent.ParticipantPermissionsChanged,check).on(RoomEvent.Disconnected,disconnected);
  check();
 });
}
function takePickerResult(){
 const api=(globalThis as {cloustraMeeting?:{pickerResult?():string|undefined}}).cloustraMeeting;
 try{return api?.pickerResult?.();}catch{return undefined;}
}
function screenShareError(error:unknown){
 if(error instanceof MeetingRequestError){
  if(error.status===409)return busyScreen;
  if(error.status===404)return '会议网关未提供共享授权，请更新网关后重新入会。';
  if(error.status===401||error.status===403)return '当前入会连接没有共享权限，请重新入会。';
  return '未能获取屏幕共享权限，请稍后重试。';
 }
 switch(error instanceof Error?error.name:''){
  case 'NotAllowedError':return '未获得屏幕共享授权。请再次点击「共享屏幕」，选择窗口并允许共享。';
  case 'NotReadableError':return '系统无法读取所选画面。请检查屏幕录制权限，或选择其他窗口。';
  case 'InvalidStateError':return '请先回到会议窗口，再点击「共享屏幕」。';
  case 'DeviceUnsupportedError':case 'NotSupportedError':return '当前浏览器无法发起屏幕共享，请在支持共享的桌面浏览器或云舱桌面版中打开会议。';
  default:return '画面未能共享。请检查会议连接后重试。';
 }
}
/** Lives above changing chat panels. Never requests a microphone or camera in its constructor. */
export class MeetingSession {
 private control?:ScreenControl;
 private pregranted=false;
 private retryProfile?:ScreenProfile;
 private yielding?:Room;
 // Old gateways cannot arbitrate simultaneous starts. Cooperating clients use
 // the same tie-break, and yield to an older presenter that cannot participate.
 private reconcilePregranted(room:Room){
  const local=room.localParticipant;
  if(!this.pregranted||this.yielding===room||!local.isScreenShareEnabled)return;
  const yieldScreen=[...room.remoteParticipants.values()].some(peer=>
   [...peer.videoTrackPublications.values()].some(pub=>pub.source===Track.Source.ScreenShare&&
    (pub.trackName!==legacyScreenName||peer.identity<local.identity)));
  if(!yieldScreen)return;
  this.yielding=room;
  void local.setScreenShareEnabled(false).then(()=>{
   if(this.room===room)this.emit({error:busyScreen});
  }).catch(()=>{
   if(this.room===room)this.emit({error:'未能停止共享，请再次点击「停止共享」。'});
  }).finally(()=>{if(this.yielding===room)this.yielding=undefined;});
 }
 private releaseScreen?:()=>Promise<void>;
 private localShare?:{track:Track;sync:()=>void};
 private value:MeetingSessionState={...idle};private listeners=new Set<(state:MeetingSessionState)=>void>();private room?:Room;private generation=0;private detach:()=>void=()=>{};private listenOnly=false;
 // A 1x desktop pane can be shorter than 720px even when it spans the whole meeting.
 // Allow a 2x sampling budget for detail. 144px camera thumbnails still fit the 320px layer.
 constructor(private createRoom=()=>new Room({adaptiveStream:{pixelDensity:Math.max(2,globalThis.devicePixelRatio||1)},dynacast:true})){}
 snapshot(){return this.value;}
 subscribe(listener:(state:MeetingSessionState)=>void){this.listeners.add(listener);return()=>{this.listeners.delete(listener);};}
 private pendingRemote?:{id:string;expired:boolean;timer:ReturnType<typeof setTimeout>};
 private occupied(room?:Room){
  const peers=room?[...room.remoteParticipants.values()]:[];
  const live=peers.some(p=>[...p.videoTrackPublications.values()].some(pub=>pub.source===Track.Source.ScreenShare));
  // A grant can precede publication or outlive its track during handoff. Never wait
  // indefinitely for a missing release, and never time out a published track.
  const id=live?undefined:peers.map(p=>p.attributes[SCREEN_SHARE_ATTRIBUTE]).find(Boolean);
  if(this.pendingRemote?.id!==id){
   clearTimeout(this.pendingRemote?.timer);
   this.pendingRemote=undefined;
   if(id){
    const timer=setTimeout(()=>{
     if(this.pendingRemote?.id===id){this.pendingRemote.expired=true;this.emit();}
    },SCREEN_START_TIMEOUT_MS);
    this.pendingRemote={id,expired:false,timer};
   }
  }
  return live||!!id&&!this.pendingRemote?.expired;
 }
 private emit(update:Partial<MeetingSessionState>={}){
  const room=this.room,remoteSharing=this.occupied(room);
  const released=this.value.remoteSharing&&!remoteSharing;
  this.value={...this.value,room,remoteSharing,
   micEnabled:!!room?.localParticipant.isMicrophoneEnabled,cameraEnabled:!!room?.localParticipant.isCameraEnabled,
   screenSharing:!!room?.localParticipant.isScreenShareEnabled,audioBlocked:!!room&&!room.canPlaybackAudio,
   ...update,revision:this.value.revision+1};
  if(released&&this.value.error===busyScreen)this.value.error='';
  for(const listener of this.listeners)listener(this.value);
 }
 async join(input:MeetingJoin,microphoneOn=true,control?:ScreenControl){const generation=++this.generation;await this.clear();if(generation!==this.generation)return;const room=this.createRoom();this.room=room;this.listenOnly=input.listenOnly;this.control=control;
  const refresh=()=>{if(this.room===room){this.reconcilePregranted(room);this.emit();}},connected=()=>{if(this.room===room)this.emit({phase:'connected'});},reconnecting=()=>{if(this.room===room)this.emit({phase:'reconnecting'});},disconnected=()=>{if(this.room===room){void this.releaseScreen?.();this.room=undefined;this.emit({...idle,phase:'rejoin-required',error:'会议连接已中断，请重新加入。'});void room.disconnect(true);}};
  const subscribed=(track:RemoteTrack,publication:RemoteTrackPublication)=>{
   if(this.room!==room)return;
   // High-DPI screen shares need native pixels. Bound camera tiles separately, including older senders.
   if(track.source===Track.Source.Camera)publication.setVideoDimensions({width:camera.width,height:camera.height});
   refresh();
  };
  room.on(RoomEvent.TrackSubscribed,subscribed);
  // A full LiveKit reconnect unpublishes and republishes the *same*
  // capture. Do not revoke its grant in between those two events.
  const unpublished=(publication:{source:Track.Source;track?:Track})=>{
   if(this.room!==room||publication.source!==Track.Source.ScreenShare)return;
   const current=this.localShare;
   if(current&&publication.track&&publication.track!==current.track)return;
   if(current&&this.value.phase==='reconnecting'&&current.track.mediaStreamTrack.readyState==='live')return;
   void this.releaseScreen?.();
  };
  const resumed=()=>{
   if(this.room!==room)return;
   if(this.localShare&&!room.localParticipant.isScreenShareEnabled){
    this.localShare.track.stop();
    void this.releaseScreen?.();
   }else this.localShare?.sync();
   connected();
  };
  room.on(RoomEvent.LocalTrackUnpublished,unpublished);
  const events=[RoomEvent.ParticipantAttributesChanged,RoomEvent.TrackPublished,RoomEvent.TrackUnpublished,RoomEvent.TrackUnsubscribed,RoomEvent.TrackMuted,RoomEvent.TrackUnmuted,RoomEvent.ParticipantConnected,RoomEvent.ParticipantDisconnected,RoomEvent.LocalTrackPublished,RoomEvent.LocalTrackUnpublished,RoomEvent.AudioPlaybackStatusChanged];for(const event of events)room.on(event,refresh);
  room.on(RoomEvent.Connected,connected).on(RoomEvent.Reconnected,resumed).on(RoomEvent.Reconnecting,reconnecting).on(RoomEvent.Disconnected,disconnected);
  this.detach=()=>{for(const e of events)room.off(e,refresh);room.off(RoomEvent.LocalTrackUnpublished,unpublished).off(RoomEvent.TrackSubscribed,subscribed).off(RoomEvent.Connected,connected).off(RoomEvent.Reconnected,resumed).off(RoomEvent.Reconnecting,reconnecting).off(RoomEvent.Disconnected,disconnected);};this.emit({...idle,phase:'joining'});
  try{await room.connect(input.serverUrl,input.token,{autoSubscribe:true});if(generation!==this.generation||this.room!==room){await room.disconnect(true);return;}
   // Decide once, before any screen request. Never treat a failed request or
   // a transient permission update on an exclusive gateway as legacy access.
   const local=room.localParticipant;
   this.pregranted=!input.listenOnly&&input.screenShareMode===undefined&&!!local.permissions?.canPublish&&
    local.permissions.canPublishSources.includes(Track.sourceToProto(Track.Source.ScreenShare))&&
    !local.attributes[SCREEN_SHARE_ATTRIBUTE];
   this.emit({phase:'connected'});if(microphoneOn&&!input.listenOnly){try{await room.localParticipant.setMicrophoneEnabled(true,{echoCancellation:true,noiseSuppression:true});}catch{if(generation===this.generation)this.emit({error:'麦克风未开启，可在会议中重新开启。'});}}
   if(generation!==this.generation||this.room!==room){await room.disconnect(true);return;}this.emit();
  }catch(error){if(generation!==this.generation){await room.disconnect(true);return;}this.detach();this.room=undefined;await room.disconnect(true);this.emit({...idle,phase:'rejoin-required',error:'未能接通会议，请检查网络后重新加入。'});throw error;}
 }
 private async action(fn:(room:Room)=>Promise<unknown>,message:string|((error:unknown)=>string)){const room=this.room;if(!room||this.value.phase==='joining')return;try{await fn(room);if(this.room===room)this.emit({error:''});}catch(error){if(this.room===room)this.emit({error:typeof message==='string'?message:message(error)});}}
 setMicrophone(enabled:boolean){if(enabled&&this.listenOnly){this.emit({error:'此连接没有麦克风发布权限，请重新入会。'});return Promise.resolve();}return this.action(room=>room.localParticipant.setMicrophoneEnabled(enabled,{echoCancellation:true,noiseSuppression:true}),'麦克风无法开启，请检查浏览器权限。');}
 setCamera(enabled:boolean){
  return this.action(room=>room.localParticipant.setCameraEnabled(enabled,
   {resolution:camera.resolution,frameRate:{ideal:20,max:20}},
   {videoEncoding:camera.encoding,videoSimulcastLayers:cameraLayers,simulcast:true,degradationPreference:'maintain-framerate'}
  ),'摄像头无法开启，语音仍可继续。');
 }
 async shareScreen(profile:ScreenProfile='1080p'){
  const room=this.room;
  if(!room||this.value.sharePending)return;
  const enable=!room.localParticipant.isScreenShareEnabled;
  if(enable && (this.listenOnly||this.value.phase!=='connected'||this.occupied(room)))return;
  const control=this.control,pregranted=this.pregranted;
  const selected=supportsScreenProfiles()?profile:'1080p';
  const {resolution,maxBitrate}=screenProfiles[selected];
  let stage:'capture'|'grant'|'publish'='capture';
  // Explicit 4K prioritizes a single full-size encoding. With a 720p alternative
  // the SFU can stay on that layer throughout a scroll, even without packet loss.
  const layers=selected==='2160p'?{simulcast:false}:{simulcast:true,screenShareSimulcastLayers:screenLayers};
  let pickerId:string|undefined;
  this.emit({sharePending:true});
  try{
   if(!enable){
    const release=this.releaseScreen;
    await this.action(async active=>{
     await active.localParticipant.setScreenShareEnabled(false);
     // Unpublishing ends capture. A slow HTTP acknowledgement must not lock the
     // picker. The gateway scopes late releases to the previous share ID.
     void release?.();
    },'未能停止共享，请再次点击「停止共享」。');
    return;
   }
   await this.action(async active=>{
    if(!pregranted&&!control)throw Error('未能确认屏幕共享权限。');
    // Capture immediately in the click. A cancelled or idle picker never takes the floor.
    const shareId=crypto.randomUUID();
    // LiveKit supplies 1080p when resolution is undefined. Zero dimensions
    // explicitly request video:true on the next click only. Keep the encoder cap.
    const retry=this.retryProfile===selected;
    this.retryProfile=undefined;
    takePickerResult();
    pickerId=shareId;
    signalPicker(shareId,true);
    const tracks=await active.localParticipant.createScreenTracks({
     contentHint:'detail',resolution:retry?{width:0,height:0,frameRate:15}:resolution,audio:false,
    });
    stage='grant';
    const video=tracks.find(t=>t.source===Track.Source.ScreenShare);
    // Until publication the room does not own these tracks and cannot stop them on leave.
    const capture=video?.mediaStreamTrack;
    const ended=()=>capture?.readyState==='ended'||video?.mediaStreamTrack.readyState==='ended';
    let protectedCorners=false;
    const pending=new Set(tracks);
    const stopPending=()=>{for(const track of pending)track.stop();pending.clear();};
    let published=false,requested=false,releasing:Promise<void>|undefined;
    const hideOutline=()=>{
     if(!published)return;
     published=false;
     if(protectedCorners)signalDesktop(shareId,'stopped');
    };
    let previous:string|undefined;
    const sync=()=>{
     if(!published||!video||this.releaseScreen!==release)return;
     const surface=capture?.getSettings?.().displaySurface??'unknown';
     if(previous===surface)return;
     const initial=previous===undefined;
     previous=surface;
     if(protectedCorners)signalDesktop(shareId,surface);
     if(!initial)this.emit();
    };
    const finish=()=>{void release();};
    const release=()=>{
     hideOutline();
     if(this.localShare?.track===video)this.localShare=undefined;
     capture?.removeEventListener?.('ended',finish);
     capture?.removeEventListener?.('configurationchange',sync);
     stopPending();
     if(this.releaseScreen===release)this.releaseScreen=undefined;
     if(!requested||!control)return Promise.resolve();
     return releasing??=releaseGrant(control,shareId);
    };
    try{
     if(!video||active!==this.room||this.value.phase!=='connected'||this.occupied(active))return;
     this.releaseScreen=release;
     if(!pregranted&&control){
      requested=true;
      try{await control(shareId,true);}
      catch(error){
       if(error instanceof MeetingRequestError&&error.status===409){
        requested=false;
        if(this.releaseScreen===release)this.releaseScreen=undefined;
       }
       throw error;
      }
      if(active!==this.room)return;
      await waitForGrant(active,shareId);
     }
     if(active!==this.room||this.value.phase!=='connected'||ended())return;
     stage='publish';
     // A failed processor must never fall back to broadcasting the desktop
     // with the local frame still on. Ignore callbacks from an older share.
     const failed=()=>{
      if(this.releaseScreen!==release||active!==this.room)return;
      const wasPublished=published;
      void release();
      if(wasPublished){
       video.stop();
       void active.localParticipant.unpublishTrack(video).catch(()=>{}).finally(()=>{
        if(this.room===active&&!this.releaseScreen)this.emit({error:screenShareError(null)});
       });
      }
     };
     protectedCorners=await protectPresenterCorners(video as LocalVideoTrack,failed);
     if(active!==this.room||this.releaseScreen!==release||ended())return;
     await active.localParticipant.publishTrack(video,{
      ...(pregranted?{name:legacyScreenName}:{}),
      screenShareEncoding:{maxBitrate,maxFramerate:15,priority:'medium'},
      ...layers,degradationPreference:'maintain-resolution',
     });
     if(this.room!==active||this.releaseScreen!==release||ended()){
      await active.localParticipant.unpublishTrack(video).catch(()=>{});
      return;
     }
     published=true;
     pending.delete(video);
     this.localShare={track:video,sync};
     capture?.addEventListener?.('ended',finish,{once:true});
     capture?.addEventListener?.('configurationchange',sync);
     sync();
    }finally{
     stopPending();
     if(!published&&this.releaseScreen===release)void release();
    }
   },error=>{
    if(stage==='capture'){
     const picker=takePickerResult();
     if(picker==='cancelled')return '已取消选择，未共享任何画面。';
     if(picker==='empty')return '未找到可共享的屏幕或窗口。请检查系统录屏权限后重试。';
     if(picker==='unavailable')return '无法打开选屏窗口。请检查系统录屏权限后重试。';
     if(error instanceof Error&&['AbortError','OverconstrainedError'].includes(error.name)){
      this.retryProfile=selected;
      return '未取得共享画面。再次点击「共享屏幕」将使用系统默认尺寸。';
     }
    }else if(error instanceof Error&&error.name==='AbortError'){
     return stage==='publish'?'画面已选好，但发布中断。请检查会议连接后重试。':'共享授权请求中断，请重试。';
    }
    return screenShareError(error);
   });
  }finally{
   if(pickerId)signalPicker(pickerId,false);
   if(this.room===room)this.emit({sharePending:false});
  }
 }
 startAudio(){return this.action(room=>room.startAudio(),'请点击播放声音，并检查设备音量。');}
 switchDevice(kind:'audioinput'|'videoinput'|'audiooutput',id:string){return this.action(room=>room.switchActiveDevice(kind,id),'暂时无法切换此设备。');}
 private async clear(){const room=this.room;void this.releaseScreen?.();this.control=undefined;this.pregranted=false;this.retryProfile=undefined;this.room=undefined;this.detach();this.detach=()=>{};this.emit({...idle});await room?.disconnect(true);}
 async leave(){++this.generation;await this.clear();}
 dispose(){return this.leave();}
}
