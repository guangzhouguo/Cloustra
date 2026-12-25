import {uiText} from '../language';
import {useEffect,useRef,useState} from 'react';
import {Track,type Participant,type Room} from 'livekit-client';
import {useMeetings} from './context';
import {MicrophoneIcon,MicrophoneLevels} from './Microphone';
import {SharedScreen,ParticipantStrip} from './SharedScreen';
import {supportsScreenProfiles,type ScreenProfile,type MeetingSession,type MeetingSessionState} from './session';
import './meeting.css';
type MediaTrack=Track;
function TrackView({track,local=false}:{track:MediaTrack;local?:boolean}){
 const target=useRef<HTMLDivElement>(null);
 useEffect(()=>{const element=track.attach();element.autoplay=true;element.muted=local;if(element instanceof HTMLVideoElement)element.playsInline=true;target.current?.append(element);void element.play().catch(()=>{});return()=>{track.detach(element);element.remove();};},[track,local]);
 return <div ref={target} className={track.kind===Track.Kind.Audio?'meeting-audio':'meeting-media'}/>;
}
function SharingStatus({track}:{track?:MediaTrack}){
 const [issue,setIssue]=useState<string>();
 const [actual,setActual]=useState<string>();
 useEffect(()=>{
  const bridge=(globalThis as {cloustraMeeting?:{onOutlineIssue?:(listener:(issue?:string)=>void)=>()=>void;
   onOutlineSurface?:(listener:(surface?:string)=>void)=>()=>void}}).cloustraMeeting;
  const detachIssue=bridge?.onOutlineIssue?.(setIssue);
  const detachSurface=bridge?.onOutlineSurface?.(setActual);
  return ()=>{detachIssue?.();detachSurface?.();};
 },[]);
 const settings=(track as {getSourceTrackSettings?:()=>MediaTrackSettings}|undefined)?.getSourceTrackSettings?.()??track?.mediaStreamTrack.getSettings();
 const size=settings?.width&&settings.height?settings.width+' × '+settings.height:'';
 const surface=actual??settings?.displaySurface;
 const label=surface==='window'?uiText('共享窗口'):surface==='monitor'?uiText('整个屏幕'):
  surface==='browser'?uiText('浏览器标签页'):uiText('共享范围');
 return <div className="meeting-sharing-status" role="status" aria-label={uiText('屏幕共享状态')}>
  <div><strong>{uiText('你正在共享屏幕')}</strong><small>{label}{size&&' · '+size}</small>
   {issue&&<small>{issue==='unidentified'?uiText('系统未提供共享区域的位置，无法显示本机绿框。'):uiText('本机绿框不可用，共享仍在继续。')}</small>}
  </div>
 </div>;
}
function Person({person,local=false,name}:{person?:Participant;local?:boolean;name:string}){
 const camera=[...(person?.videoTrackPublications.values()??[])].find(p=>p.source===Track.Source.Camera&&!p.isMuted)?.track;
 return <div className="meeting-person" aria-label={name+(local?uiText('，本机'):'')}>
  {camera?<TrackView track={camera} local={local}/>:<span className="meeting-person-avatar">{name.slice(0,1)}</span>}
  <span className="meeting-person-name"><MicrophoneIcon person={person}/><span>{name}</span></span>
 </div>;
}
export function ShareControls({session,state}:{session:MeetingSession;state:MeetingSessionState}){
 const [profile,setProfile]=useState<ScreenProfile>('1080p');
 if(typeof navigator.mediaDevices?.getDisplayMedia!=='function'&&!state.screenSharing)
  return <span className="meeting-share-hint">{uiText('此浏览器可观看共享')}</span>;
 const busy=state.remoteSharing&&!state.screenSharing;
 return <div className="meeting-share-actions">
  <button type="button" title={busy?uiText('已有参会者正在共享屏幕。'):undefined}
   disabled={busy || state.sharePending || (!state.screenSharing && state.phase!=='connected')}
   aria-pressed={state.screenSharing} onClick={()=>void session.shareScreen(profile)}>
   {state.screenSharing?uiText('停止共享'):state.sharePending?uiText('选择中…'):uiText('共享屏幕')}
  </button>
  {!state.screenSharing && supportsScreenProfiles() &&
   <select aria-label={uiText('共享清晰度')} title={uiText('选择发起共享时的目标清晰度')} value={profile} disabled={state.sharePending}
    onChange={event=>setProfile(event.target.value as ScreenProfile)}>
    <option value="1080p">1080p</option><option value="1440p">2K</option><option value="2160p">{uiText('4K（高带宽）')}</option>
   </select>}
 </div>;
}

export function RoomView({room,roster}:{room:Room;roster?:{id:string;name:string}[]}){
 const remote=[...room.remoteParticipants.values()];
 const participants=[room.localParticipant,...remote];
 const name=(person:Participant)=>person===room.localParticipant?uiText('我'):roster?.find(p=>p.id===person.identity)?.name??uiText('参会者');
 const screen=remote.flatMap(person=>[...person.videoTrackPublications.values()]
  .filter(p=>p.source===Track.Source.ScreenShare&&!p.isMuted&&p.track)
  .map(p=>({id:p.trackSid,track:p.track!,dimensions:p.dimensions,name:name(person)})))[0];
 const sharingHere=room.localParticipant.isScreenShareEnabled;
 const [peopleHidden,setPeopleHidden]=useState(false);
 const [floating,setFloating]=useState(false);
 return <div className={'meeting-stage'+(screen?' has-share':'')+(screen&&peopleHidden?' people-hidden':'')}>
  {sharingHere && <SharingStatus track={room.localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track}/>}
  {screen && <SharedScreen current={screen} peopleHidden={peopleHidden} floating={floating} toggleFloating={()=>setFloating(value=>!value)} togglePeople={()=>setPeopleHidden(value=>!value)}/>}
  <ParticipantStrip floating={!!screen&&floating}>{participants.map(person=><Person key={person.identity||'local'} person={person} local={person===room.localParticipant} name={name(person)}/>)}{roster?.filter(p=>!participants.some(person=>person.identity===p.id)).map(p=><Person key={p.id} name={p.name}/>)}</ParticipantStrip>
  {[...room.remoteParticipants.values()].flatMap(person=>[...person.audioTrackPublications.values()].filter(p=>p.track).map(p=><TrackView key={p.trackSid} track={p.track!}/>))}
 </div>;
}
const phases={idle:'准备加入',joining:'正在加入…',connected:'已接通',reconnecting:'正在重连…','rejoin-required':'连接已中断'};
export function MeetingActions({threadId,canSend}:{threadId:string;canSend:boolean}){
 const m=useMeetings();if(!m.enabled)return null;const current=m.meetings.find(x=>x.threadId===threadId);
 return <span className="meeting-actions">{current?<button onClick={()=>m.inspect(current)}>{uiText('加入会议 · ')}{current.participantCount}{uiText(' 人')}</button>:<><button aria-label={uiText('发起语音会议')} disabled={!canSend||m.busy} onClick={()=>m.start(threadId,'audio')}>{uiText('语音')}</button><button aria-label={uiText('发起视频会议')} disabled={!canSend||m.busy} onClick={()=>m.start(threadId,'video')}>{uiText('视频')}</button></>}</span>;
}
export function MeetingStartError({threadId}:{threadId:string}){
 const {startError}=useMeetings();
 return startError?.threadId===threadId?<p className="social-error" role="alert">{startError.message}</p>:null;
}
export function MeetingInvites(){
 const m=useMeetings(),[dismissed,setDismissed]=useState(new Set<string>());
 if(m.open)return null;const incoming=m.meetings.filter(x=>x.creatorId!==m.actorId&&x.id!==m.selected?.id&&!dismissed.has(x.id));
 return incoming.length?<aside className="meeting-invites" aria-label={uiText('会议邀请')}>{incoming.map(item=>{const conversation=m.conversations.find(c=>c.id===item.threadId),name=conversation?.members.find(p=>p.id===item.creatorId)?.name??'好友';return <div key={item.id}><span><strong>{name}{uiText(' 邀请你开会')}</strong><small>{conversation?.kind==='group'?conversation.name:uiText('快速会议')} · {item.participantCount}{uiText(' 人')}</small></span><button aria-label={uiText('加入 ')+name+uiText(' 的会议')} onClick={()=>m.inspect(item)}>{uiText('加入')}</button><button aria-label={uiText('暂不加入')} onClick={()=>setDismissed(old=>new Set([...old,item.id]))}>{uiText('稍后')}</button></div>;})}</aside>:null;
}
export function MeetingOverlay(){
 const m=useMeetings(),[devices,setDevices]=useState<MediaDeviceInfo[]>([]),[settings,setSettings]=useState(false);const room=m.state.room;
 useEffect(()=>{if(!settings||!navigator.mediaDevices?.enumerateDevices)return;let stopped=false;void navigator.mediaDevices.enumerateDevices().then(value=>{if(!stopped)setDevices(value);}).catch(()=>{});return()=>{stopped=true;};},[settings,m.state.micEnabled,m.state.cameraEnabled]);
 const direct=/^\/social\/meet\/[a-f0-9-]{36}\/?$/i.test(location.pathname);
 if(!m.open){return m.leaseId?<aside className="meeting-mini" aria-label={uiText('正在进行的会议')}><span><i/>{phases[m.state.phase]}</span><button aria-label={uiText('返回会议')} onClick={()=>m.setOpen(true)}>{uiText('返回会议')}</button><button onClick={m.leave}>{uiText('离开')}</button></aside>:null;}
 const title=m.conversations.find(c=>c.id===m.selected?.threadId)?.name??'快速会议',ended=m.selected?.state==='ended';
 return <MicrophoneLevels room={m.state.phase==='connected'?room:undefined}><section className="meeting-panel" role="dialog" aria-modal="true" aria-labelledby="meeting-title">
  <header><div><small>{uiText('CLOUSTRA · 快速会议')}</small><h2 id="meeting-title">{uiText('云舱会议')}</h2><p>{title}</p></div><button aria-label={m.leaseId?uiText('收起会议'):uiText('关闭会议面板')} onClick={()=>m.setOpen(false)}>{m.leaseId?uiText('收起'):uiText('关闭')}</button></header>
  <div className="meeting-body">
   {room?<RoomView room={room} roster={m.selected?.participants}/>:<div className="meeting-ready"><span className="meeting-ready-icon">◉</span><h3>{ended?uiText('会议已结束'):m.actorId?uiText('准备好就加入'):uiText('登录后加入会议')}</h3><p>{ended?uiText('你可以回到聊天继续讨论。'):uiText('摄像头默认关闭，麦克风可在会议中随时开关。')}</p>
    {!m.actorId&&direct&&<a href={'/account/?meeting='+location.pathname.split('/').filter(Boolean).at(-1)}>{uiText('登录云舱账号')}</a>}
    {m.actorId&&m.selected&&!ended&&<div className="meeting-join"><button disabled={m.busy} onClick={()=>m.join(true)}>{uiText('开启麦克风进会')}</button><button disabled={m.busy} onClick={()=>m.join(false)}>{uiText('不开启麦克风进会')}</button></div>}
    {m.actorId&&!m.enabled&&!m.selected&&<p>{uiText('会议服务尚未启用或暂时无法连接。')}</p>}
   </div>}
   {(m.error||m.state.error)&&<p className="meeting-notice" role="status">{m.error||uiText(m.state.error)}</p>}
   {!m.leaseId&&m.selected&&!ended&&m.error.includes('另一页面或设备')&&<button className="meeting-takeover" disabled={m.busy} onClick={()=>m.join(false,true)}>{uiText('转到此设备 · 关闭麦克风')}</button>}
   {m.state.audioBlocked&&<button className="meeting-enable-audio" onClick={()=>void m.session.startAudio()}>{uiText('点击播放会议声音')}</button>}
   {settings&&room&&<div className="meeting-settings">{(['audioinput','videoinput','audiooutput'] as const).map(kind=><label key={kind}>{kind==='audioinput'?uiText('麦克风'):kind==='videoinput'?uiText('摄像头'):uiText('扬声器')}<select defaultValue="" onChange={e=>void m.session.switchDevice(kind,e.target.value)}><option value="" disabled>{uiText('选择设备')}</option>{devices.filter(d=>d.kind===kind).map((d,i)=><option key={d.deviceId||i} value={d.deviceId}>{d.label||uiText('设备 ')+(i+1)}</option>)}</select></label>)}</div>}
  </div>
  <footer><p role="status" aria-label={uiText('会议连接状态')}><i className={m.state.phase==='connected'?'live':''}/>{ended?uiText('已结束'):phases[m.state.phase]}{m.leaseId?' · '+Math.max(m.selected?.participantCount??0,room?1+room.remoteParticipants.size:0)+uiText(' 人'):''}</p>
   <div className="meeting-controls">{m.leaseId&&<>
    <button aria-pressed={m.state.micEnabled} aria-label={m.state.micEnabled?uiText('关闭麦克风'):uiText('开启麦克风')} onClick={()=>void m.session.setMicrophone(!m.state.micEnabled)}><MicrophoneIcon person={room?.localParticipant} decorative/>{m.state.micEnabled?uiText('麦克风开'):uiText('麦克风关')}</button>
    <button aria-pressed={m.state.cameraEnabled} aria-label={m.state.cameraEnabled?uiText('关闭摄像头'):uiText('开启摄像头')} onClick={()=>void m.session.setCamera(!m.state.cameraEnabled)}>{m.state.cameraEnabled?uiText('摄像头开'):uiText('摄像头关')}</button>
    <ShareControls session={m.session} state={m.state}/>
    <button aria-expanded={settings} onClick={()=>setSettings(v=>!v)}>{uiText('设备')}</button><button className="meeting-leave" onClick={m.leave}>{uiText('离开会议')}</button>
   </>}{m.selected&&<><button onClick={m.copyLink}>{uiText('复制邀请')}</button><a href={'/social/meet/'+m.selected.id} target="_blank" rel="noreferrer">{uiText('独立会议页 ↗')}</a></>}{m.selected?.creatorId===m.actorId&&!ended&&<button disabled={m.busy} className="meeting-end" onClick={m.end}>{uiText('结束会议')}</button>}</div>
   <small>{uiText('通话和共享内容实时传输 · 默认不录制')}</small>
  </footer>
 </section></MicrophoneLevels>;
}
