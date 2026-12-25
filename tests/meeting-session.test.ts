import * as presenter from '../src/client/meetings/presenter-corners';
import {expect,it,vi} from 'vitest';
import {EventEmitter} from 'node:events';
import {RoomEvent,Track,type Room,type TrackPublishOptions,type VideoCaptureOptions} from 'livekit-client';
import {MeetingSession} from '../src/client/meetings/session';
import {MeetingRequestError} from '../src/client/meetings/request';
import {SCREEN_SHARE_ATTRIBUTE,SCREEN_START_TIMEOUT_MS,type MeetingJoin} from '../src/shared/meetings';
class FakeRoom extends EventEmitter {
 calls:string[]=[];canPlaybackAudio=true;remoteParticipants=new Map();state='disconnected';connectWait=Promise.resolve();denyMicrophone=false;
 control=async(shareId:string,enabled:boolean)=>{
  this.localParticipant.permissions.canPublishSources=enabled?[Track.sourceToProto(Track.Source.ScreenShare)]:[Track.sourceToProto(Track.Source.Camera)];
  this.localParticipant.attributes[SCREEN_SHARE_ATTRIBUTE]=enabled?shareId:'';
  this.emit(RoomEvent.ParticipantAttributesChanged);
 };
 track={source:Track.Source.ScreenShare,mediaStreamTrack:{readyState:'live'},stop:vi.fn()};
 localParticipant={permissions:{canPublish:true,canPublishSources:[Track.sourceToProto(Track.Source.Camera)]},attributes:{} as Record<string,string>,identity:'lease',isMicrophoneEnabled:false,isCameraEnabled:false,isScreenShareEnabled:false,
  setMicrophoneEnabled:async(value:boolean)=>{this.calls.push('microphone:'+value);if(this.denyMicrophone)throw Error('denied');this.localParticipant.isMicrophoneEnabled=value;},
  setCameraEnabled:async(value:boolean,_capture?:VideoCaptureOptions,_publish?:TrackPublishOptions)=>{this.calls.push('camera:'+value);this.localParticipant.isCameraEnabled=value;},
  createScreenTracks:async(_options?:import('livekit-client').ScreenShareCaptureOptions)=>[this.track],
  publishTrack:async(_track:unknown,_options?:TrackPublishOptions)=>{this.localParticipant.isScreenShareEnabled=true;},
  setScreenShareEnabled:async(value:boolean)=>{this.localParticipant.isScreenShareEnabled=value;}};
 async connect(){this.calls.push('connect');await this.connectWait;this.state='connected';this.emit(RoomEvent.Connected);}
 async disconnect(){this.calls.push('disconnect');this.state='disconnected';this.localParticipant.isMicrophoneEnabled=false;this.localParticipant.isCameraEnabled=false;this.emit(RoomEvent.Disconnected);}
 async startAudio(){this.canPlaybackAudio=true;this.emit(RoomEvent.AudioPlaybackStatusChanged);}
}
const join:MeetingJoin={leaseId:'lease',listenOnly:false,serverUrl:'wss://meet.example',token:'fixture',meeting:{id:'room',threadId:'thread',kind:'video',creatorId:'a',state:'active',participantCount:1,createdAt:0,endedAt:null}};
it('keeps two-way camera publishing bounded and avoids rebuilding the call on every speaker change',async()=>{
 const room=new FakeRoom(),camera=vi.spyOn(room.localParticipant,'setCameraEnabled');
 const session=new MeetingSession(()=>room as unknown as Room);
 await session.join(join,false);
 await session.setCamera(true);
 const [,capture,publish]=camera.mock.calls[0];
 expect.soft(capture?.resolution?.width).toBeLessThanOrEqual(640);
 expect.soft(publish?.videoEncoding?.maxBitrate).toBeLessThanOrEqual(400000);
 expect.soft(publish?.videoEncoding?.maxFramerate).toBeLessThanOrEqual(24);
 expect.soft(publish?.videoSimulcastLayers?.some(layer=>layer.width<=320)).toBe(true);
 const before=session.snapshot();
 room.emit(RoomEvent.ActiveSpeakersChanged,[]);
 expect(session.snapshot()).toBe(before);
 room.emit(RoomEvent.TrackMuted);
 expect(session.snapshot()).not.toBe(before);
 await session.leave();
});
it('keeps high-density camera tiles within budget even with an older sender, leaving screen and audio untouched',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 await session.join(join,false);
 const publication={setVideoDimensions:vi.fn()};
 room.emit(RoomEvent.TrackSubscribed,{source:Track.Source.ScreenShare},publication);
 room.emit(RoomEvent.TrackSubscribed,{source:Track.Source.Microphone},publication);
 expect(publication.setVideoDimensions).not.toHaveBeenCalled();
 room.emit(RoomEvent.TrackSubscribed,{source:Track.Source.Camera},publication);
 expect(publication.setVideoDimensions).toHaveBeenCalledWith({width:640,height:360});
 await session.leave();
 room.emit(RoomEvent.TrackSubscribed,{source:Track.Source.Camera},publication);
 expect(publication.setVideoDimensions).toHaveBeenCalledTimes(1);
});
it('captures only after an explicit join, keeps camera off, and releases tracks on leave',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);expect(room.calls).toEqual([]);
 await session.join(join);expect(room.calls).toEqual(['connect','microphone:true']);expect(session.snapshot()).toMatchObject({phase:'connected',micEnabled:true,cameraEnabled:false});
 await session.leave();expect(room.calls.at(-1)).toBe('disconnect');expect(session.snapshot()).toMatchObject({phase:'idle',micEnabled:false,room:undefined});
});
it.each([false,true])('cannot resurrect a disposed session when an old connection completes later [connection started=%s]',async(started)=>{
 let finish!:()=>void;const room=new FakeRoom();room.connectWait=new Promise<void>(r=>finish=r);const session=new MeetingSession(()=>room as unknown as Room),pending=session.join(join);
 if(started)await new Promise<void>(r=>setImmediate(r));else await Promise.resolve();await session.leave();finish();await pending;
 expect(session.snapshot()).toMatchObject({phase:'idle',room:undefined});expect(room.calls).not.toContain('microphone:true');expect(room.state).toBe('disconnected');
});
it('allows listen-only and permission denial without falsely claiming that capture is enabled',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);await session.join({...join,listenOnly:true});expect(room.calls).toEqual(['connect']);expect(session.snapshot().micEnabled).toBe(false);await session.leave();
 const denied=new FakeRoom();denied.denyMicrophone=true;const listening=new MeetingSession(()=>denied as unknown as Room);await listening.join(join);expect(listening.snapshot()).toMatchObject({phase:'connected',micEnabled:false});expect(listening.snapshot().error).not.toBe('');await listening.leave();
});
it('reports reconnect and blocked playback and keeps the call when screen sharing is unsupported',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);await session.join(join,true,room.control);
 vi.spyOn(room.localParticipant,'createScreenTracks').mockRejectedValueOnce(new DOMException('unsupported','NotSupportedError'));
 room.canPlaybackAudio=false;room.emit(RoomEvent.AudioPlaybackStatusChanged);expect(session.snapshot().audioBlocked).toBe(true);await session.startAudio();expect(session.snapshot().audioBlocked).toBe(false);
 room.emit(RoomEvent.Reconnecting);expect(session.snapshot().phase).toBe('reconnecting');room.emit(RoomEvent.Reconnected);expect(session.snapshot().phase).toBe('connected');
 await session.shareScreen();expect(session.snapshot()).toMatchObject({phase:'connected',screenSharing:false,micEnabled:true});expect(session.snapshot().error).toContain('当前浏览器');await session.leave();
});

it('joins muted without capturing audio and can enable the microphone in the same session',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 await session.join(join,false);
 expect(room.calls).toEqual(['connect']);
 await session.setMicrophone(true);
 expect(session.snapshot().micEnabled).toBe(true);
 await session.leave();
});
it('keeps the call after a cancelled picker and clears the hint when the next share succeeds',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 const capture=vi.spyOn(room.localParticipant,'createScreenTracks');
 capture.mockRejectedValueOnce(new DOMException('cancelled','AbortError'));
 await session.join(join,true,room.control);await session.setCamera(true);await session.shareScreen();
 expect(session.snapshot()).toMatchObject({phase:'connected',micEnabled:true,cameraEnabled:true,screenSharing:false,error:expect.stringContaining('再次点击')});
 await session.shareScreen();
 expect(session.snapshot()).toMatchObject({screenSharing:true,error:''});
 vi.spyOn(room.localParticipant,'setScreenShareEnabled').mockRejectedValueOnce(Error('stop failed'));
 await session.shareScreen();
 expect(session.snapshot()).toMatchObject({screenSharing:true,error:expect.stringContaining('停止共享')});
 await session.leave();
});

it('keeps a low layer for automatic and 2K sharing but sends explicit 4K as one stream',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 const attempts:{capture?:import('livekit-client').ScreenShareCaptureOptions;publish?:TrackPublishOptions}[]=[];
 const captures=vi.spyOn(room.localParticipant,'createScreenTracks');
 room.localParticipant.publishTrack=async(_track,publish)=>{attempts.push({capture:captures.mock.calls.at(-1)?.[0],publish});};
 await session.join(join,false,room.control);
 await session.shareScreen();
 await session.shareScreen('1440p');
 await session.shareScreen('2160p');
 expect(attempts.map(a=>a.capture?.resolution?.height)).toEqual([undefined,1440,2160]);
 for(const {capture,publish} of attempts){
  expect(capture?.contentHint).toBe('detail');
  expect(publish?.screenShareEncoding?.maxBitrate).toBeGreaterThanOrEqual(4_000_000);
  expect(publish?.screenShareEncoding?.maxBitrate).toBeLessThanOrEqual(12_000_000);
  if(capture?.resolution?.height===2160){
   expect(publish?.simulcast).toBe(false);
   expect(publish?.screenShareSimulcastLayers).toBeUndefined();
  }else{
   expect(publish?.simulcast).toBe(true);
   expect(publish?.screenShareSimulcastLayers?.some(layer=>layer.height<=720)).toBe(true);
  }
  expect(publish?.degradationPreference).toBe('maintain-resolution');
 }
 await session.leave();
});

it('does not open a second picker during capture or request a screen from a listen-only seat',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 let finish!:()=>void;
 room.localParticipant.createScreenTracks=async()=>{room.calls.push('picker');await new Promise<void>(done=>{finish=done;});return [room.track];};
 await session.join(join,false,room.control);
 const attempt=session.shareScreen();
 void session.shareScreen();
 expect(room.calls.filter(c=>c==='picker')).toHaveLength(1);
 finish();await attempt;
 await session.join({...join,listenOnly:true},false);
 void session.shareScreen();
 expect(room.calls.filter(c=>c==='picker')).toHaveLength(1);
 await session.leave();
});

it('stops unpublished capture on a failed grant and releases the seat on native stop',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 const control=vi.fn(room.control).mockRejectedValueOnce(Error('server unavailable'));
 await session.join(join,false,control);
 await session.shareScreen();
 expect(room.track.stop).toHaveBeenCalledOnce();
 expect(session.snapshot().screenSharing).toBe(false);
 await session.shareScreen();
 expect(session.snapshot().screenSharing).toBe(true);
 const active=room.localParticipant.attributes[SCREEN_SHARE_ATTRIBUTE];
 room.localParticipant.isScreenShareEnabled=false;
 room.emit(RoomEvent.LocalTrackUnpublished,{source:Track.Source.ScreenShare});
 expect(control).toHaveBeenCalledWith(active,false);
 expect(session.snapshot().screenSharing).toBe(false);
 await session.leave();
});
it('does not publish a picker result into a different room after leaving',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 const control=vi.fn(room.control);
 await session.join(join,false,control);
 const attempt=session.shareScreen();
 await session.leave();
 await attempt;
 expect(room.track.stop).toHaveBeenCalledOnce();
 expect(control).not.toHaveBeenCalled();
});

it('shows a lost race before the winning participant update arrives and keeps audio and camera live',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 const control=vi.fn(room.control).mockRejectedValueOnce(new MeetingRequestError('busy',409));
 await session.join(join,true,control);
 await session.setCamera(true);
 await session.shareScreen();
 expect(room.track.stop).toHaveBeenCalledOnce();
 expect(control).toHaveBeenCalledOnce();
 expect(session.snapshot()).toMatchObject({error:'已有参会者正在共享屏幕。',screenSharing:false,micEnabled:true,cameraEnabled:true});
 await session.leave();
});
it('unblocks an unused grant after timeout but never expires an active remote screen',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 await session.join(join,false,room.control);
 vi.useFakeTimers();
 try{
  const peer={attributes:{[SCREEN_SHARE_ATTRIBUTE]:'pending'},videoTrackPublications:new Map()};
  room.remoteParticipants.set('other',peer);
  room.emit(RoomEvent.ParticipantAttributesChanged);
  expect(session.snapshot().remoteSharing).toBe(true);
  vi.advanceTimersByTime(SCREEN_START_TIMEOUT_MS);
  expect(session.snapshot().remoteSharing).toBe(false);
  peer.videoTrackPublications.set('video',{source:Track.Source.ScreenShare});
  room.emit(RoomEvent.TrackPublished);
  vi.advanceTimersByTime(2*SCREEN_START_TIMEOUT_MS);
  expect(session.snapshot().remoteSharing).toBe(true);
  room.remoteParticipants.clear();
  room.emit(RoomEvent.ParticipantDisconnected);
  expect(session.snapshot().remoteSharing).toBe(false);
 }finally{vi.useRealTimers();await session.leave();}
});
it('stops capture immediately when leaving while the permission request is still pending',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 let finish!:()=>void;
 const slow=new Promise<void>(resolve=>{finish=resolve;});
 const control=vi.fn(room.control).mockImplementationOnce(()=>slow);
 await session.join(join,false,control);
 const attempt=session.shareScreen();
 await vi.waitFor(()=>expect(control).toHaveBeenCalledOnce());
 await session.leave();
 expect(room.track.stop).toHaveBeenCalledOnce();
 finish();
 await attempt;
 expect(room.localParticipant.isScreenShareEnabled).toBe(false);
});
it('uses a legacy join grant only when screen publication is explicitly allowed on entry',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 const control=vi.fn(room.control).mockRejectedValue(new MeetingRequestError('missing',404));
 Object.assign(room.localParticipant,{permissions:{canPublish:true,canPublishSources:[Track.sourceToProto(Track.Source.ScreenShare)]}});
 await session.join(join,false,control);
 await session.shareScreen();
 expect(session.snapshot().screenSharing).toBe(true);
 await session.shareScreen();
 expect(control).not.toHaveBeenCalled();
 await session.leave();
});
it('never falls back to publishing after a failed exclusive permission check',async()=>{
 for(const status of [403,404,409,503]){
  const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
  Object.assign(room.localParticipant,{permissions:{canPublish:true,canPublishSources:[Track.sourceToProto(Track.Source.ScreenShare)]}});
  const control=vi.fn(room.control).mockRejectedValue(new MeetingRequestError('denied',status));
  await session.join({...join,screenShareMode:'exclusive'},false,control);
  await session.shareScreen();
  expect(room.track.stop).toHaveBeenCalledOnce();
  expect(session.snapshot().screenSharing).toBe(false);
  expect(control).toHaveBeenCalled();
  await session.leave();
 }
});

it('lets the same presenter start again while the last stop acknowledgement is delayed',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 let finish!:()=>void;
 const delayed=new Promise<void>(resolve=>{finish=resolve;});
 await session.join(join,false,(id,start)=>start?room.control(id,true):delayed);
 await session.shareScreen();
 const old=room.localParticipant.attributes[SCREEN_SHARE_ATTRIBUTE];
 const stopping=session.shareScreen();
 try{
  await vi.waitFor(()=>expect(session.snapshot()).toMatchObject({screenSharing:false,sharePending:false}));
  await session.shareScreen();
  expect(session.snapshot().screenSharing).toBe(true);
  expect(room.localParticipant.attributes[SCREEN_SHARE_ATTRIBUTE]).not.toBe(old);
 }finally{finish();await stopping;await session.leave();}
});

it('signals the desktop only for a live share, including native stop and leave',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 const changed=vi.fn();
 const protection=vi.spyOn(presenter,'protectPresenterCorners').mockResolvedValue(true);
 vi.stubGlobal('cloustraMeeting',{shareChanged:changed});
 Object.assign(room.track.mediaStreamTrack,{getSettings:()=>({displaySurface:'monitor'})});
 try{
  await session.join(join,false,room.control);
  await session.shareScreen();
  const first=room.localParticipant.attributes[SCREEN_SHARE_ATTRIBUTE];
  expect(changed).toHaveBeenLastCalledWith(first,'monitor',true);
  room.localParticipant.isScreenShareEnabled=false;
  room.emit(RoomEvent.LocalTrackUnpublished,{source:Track.Source.ScreenShare});
  expect(changed).toHaveBeenLastCalledWith(first,'stopped',true);
  await session.shareScreen();
  const second=room.localParticipant.attributes[SCREEN_SHARE_ATTRIBUTE];
  expect(second).not.toEqual(first);
  await session.leave();
  expect(changed).toHaveBeenLastCalledWith(second,'stopped',true);
 }finally{protection.mockRestore();vi.unstubAllGlobals();await session.leave();}
});

it('recovers from an interrupted stop without letting an old stop cancel a new presenter',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 let lost=true;
 const control=async(id:string,start:boolean)=>{
  if(!start&&lost){lost=false;throw new TypeError('network interrupted');}
  if(start||room.localParticipant.attributes[SCREEN_SHARE_ATTRIBUTE]===id)
   await room.control(id,start);
 };
 await session.join(join,false,control);
 await session.shareScreen();
 await session.shareScreen();
 await vi.waitFor(()=>expect(room.localParticipant.attributes[SCREEN_SHARE_ATTRIBUTE]).toBe(''));
 await session.shareScreen();
 expect(session.snapshot().screenSharing).toBe(true);
 await session.leave();
});

it('waits for both the current share ID and screen publish permission in either order',async()=>{
 for(const grantFirst of [true,false]){
  const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
  const local=room.localParticipant,publish=vi.spyOn(local,'publishTrack');
  const grant=(id:string)=>{local.attributes[SCREEN_SHARE_ATTRIBUTE]=id;room.emit(RoomEvent.ParticipantAttributesChanged);};
  const permit=()=>{local.permissions.canPublishSources=[Track.sourceToProto(Track.Source.ScreenShare)];room.emit(RoomEvent.ParticipantPermissionsChanged);};
  let id='';
  await session.join({...join,screenShareMode:'exclusive'},false,async(key,enabled)=>{
   if(!enabled)return;
   id=key;if(grantFirst)grant(key);else permit();
  });
  const starting=session.shareScreen();
  await vi.waitFor(()=>expect(id).not.toBe(''));
  expect(publish).not.toHaveBeenCalled();
  if(grantFirst)permit();else grant(id);
  await starting;
  expect(publish).toHaveBeenCalledOnce();
  expect(room.listenerCount(RoomEvent.ParticipantPermissionsChanged)).toBe(0);
  await session.leave();
 }
});
it('stops the unpublished capture and releases the seat if screen permission never arrives',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 const publish=vi.spyOn(room.localParticipant,'publishTrack');
 const control=vi.fn(async(key:string,enabled:boolean)=>{room.localParticipant.attributes[SCREEN_SHARE_ATTRIBUTE]=enabled?key:'';});
 await session.join({...join,screenShareMode:'exclusive'},false,control);
 vi.useFakeTimers();
 try{
  const attempt=session.shareScreen();
  await vi.advanceTimersByTimeAsync(5100);await attempt;
  expect(publish).not.toHaveBeenCalled();
  expect(room.track.stop).toHaveBeenCalledOnce();
  expect(control).toHaveBeenCalledWith(control.mock.calls[0][0],false);
  expect(room.listenerCount(RoomEvent.ParticipantPermissionsChanged)).toBe(0);
 }finally{vi.useRealTimers();await session.leave();}
});

it('keeps the same live share and border while reconnecting, and reacts to a surface change',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 const changed=vi.fn(),events=new EventTarget();
 const protection=vi.spyOn(presenter,'protectPresenterCorners').mockResolvedValue(true);
 vi.stubGlobal('cloustraMeeting',{shareChanged:changed});
 let surface='monitor';
 Object.assign(room.track.mediaStreamTrack,{getSettings:()=>({displaySurface:surface}),
  addEventListener:events.addEventListener.bind(events),removeEventListener:events.removeEventListener.bind(events)});
 try{
  await session.join(join,false,room.control);
  await session.shareScreen();
  const id=room.localParticipant.attributes[SCREEN_SHARE_ATTRIBUTE];
  room.emit(RoomEvent.Reconnecting);
  room.localParticipant.isScreenShareEnabled=false;
  room.emit(RoomEvent.LocalTrackUnpublished,{source:Track.Source.ScreenShare,track:room.track});
  room.localParticipant.isScreenShareEnabled=true;
  room.emit(RoomEvent.LocalTrackPublished,{source:Track.Source.ScreenShare,track:room.track});
  room.emit(RoomEvent.Reconnected);
  expect(room.localParticipant.attributes[SCREEN_SHARE_ATTRIBUTE]).toBe(id);
  expect(changed.mock.calls).toEqual([[id,'monitor',true]]);
  surface='window';events.dispatchEvent(new Event('configurationchange'));
  expect(changed).toHaveBeenLastCalledWith(id,'window',true);
  surface='monitor';events.dispatchEvent(new Event('configurationchange'));
  expect(changed).toHaveBeenLastCalledWith(id,'monitor',true);
  await session.shareScreen();
  surface='window';events.dispatchEvent(new Event('configurationchange'));
  expect(changed).toHaveBeenLastCalledWith(id,'stopped',true);
 }finally{protection.mockRestore();await session.leave();vi.unstubAllGlobals();}
});

it('retries an aborted capture on a fresh click without size constraints, never reserving the floor on abort',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 const floor=vi.spyOn(room,'control'),capture=vi.spyOn(room.localParticipant,'createScreenTracks');
 await session.join(join,true,room.control);
 capture.mockRejectedValueOnce(new DOMException('Invalid capture constraints','AbortError'));
 await session.shareScreen('1440p');
 expect(capture).toHaveBeenCalledTimes(1);
 expect(floor).not.toHaveBeenCalled();
 expect(session.snapshot()).toMatchObject({sharePending:false,screenSharing:false});
 await session.shareScreen('1440p');
 expect(capture.mock.calls[1][0]?.resolution).toMatchObject({width:0,height:0});
 expect(session.snapshot().screenSharing).toBe(true);
 await session.shareScreen();
 await session.shareScreen('1440p');
 expect(capture.mock.calls[2][0]?.resolution).toMatchObject({width:2560,height:1440});
 await session.leave();
});

it('distinguishes a failure after capture from an aborted source picker',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 await session.join(join,true,room.control);
 vi.spyOn(room.localParticipant,'publishTrack').mockRejectedValueOnce(new DOMException('cancelled','AbortError'));
 await session.shareScreen();
 expect(session.snapshot().error).toContain('发布');
 expect(room.track.stop).toHaveBeenCalledOnce();
 await session.leave();
});

it.each([['cancelled','已取消选择'],['empty','可共享的屏幕'],['unavailable','选屏窗口']])('reports desktop picker outcome %s without sending a grant',async(result,text)=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 const control=vi.spyOn(room,'control');
 const capture=vi.spyOn(room.localParticipant,'createScreenTracks');
 vi.stubGlobal('cloustraMeeting',{pickerResult:()=>result});
 try{
  await session.join(join,true,room.control);
  capture.mockRejectedValueOnce(new DOMException('Invalid capture constraints','AbortError'));
  await session.shareScreen();
  expect(session.snapshot().error).toContain(text);
  expect(control).not.toHaveBeenCalled();
  expect(capture).toHaveBeenCalledOnce();
 }finally{await session.leave();vi.unstubAllGlobals();}
});

it('keeps sharing without desktop strokes when the capture pipeline is unavailable',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 const changed=vi.fn();
 vi.stubGlobal('cloustraMeeting',{cornerVersion:1,shareChanged:changed});
 vi.stubGlobal('MediaStreamTrackProcessor',undefined);
 try{
  await session.join(join,false,room.control);
  await session.shareScreen();
  expect(session.snapshot().screenSharing).toBe(true);
  await session.shareScreen();
  expect(changed).not.toHaveBeenCalled();
 }finally{await session.leave();vi.unstubAllGlobals();}
});

it('removes local strokes and releases only the failed presentation when processing stops',async()=>{
 const room=new FakeRoom(),session=new MeetingSession(()=>room as unknown as Room);
 const changed=vi.fn();
 const protection=vi.spyOn(presenter,'protectPresenterCorners').mockResolvedValue(true);
 const unpublishTrack=vi.fn(async()=>{room.localParticipant.isScreenShareEnabled=false;});
 Object.assign(room.localParticipant,{unpublishTrack});
 vi.stubGlobal('cloustraMeeting',{shareChanged:changed});
 try{
  await session.join(join,false,room.control);
  await session.shareScreen();
  const first=room.localParticipant.attributes[SCREEN_SHARE_ATTRIBUTE];
  const fail=protection.mock.calls[0][1];
  fail();
  await vi.waitFor(()=>expect(session.snapshot().screenSharing).toBe(false));
  expect(changed).toHaveBeenLastCalledWith(first,'stopped',true);
  expect(room.localParticipant.attributes[SCREEN_SHARE_ATTRIBUTE]).toBe('');
  expect(unpublishTrack).toHaveBeenCalledWith(room.track);
  await session.shareScreen();
  fail();
  expect(unpublishTrack).toHaveBeenCalledTimes(1);
  expect(session.snapshot().screenSharing).toBe(true);
 }finally{protection.mockRestore();await session.leave();vi.unstubAllGlobals();}
});
