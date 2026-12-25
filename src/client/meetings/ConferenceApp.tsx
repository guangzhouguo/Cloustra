import {LanguagePicker} from '../LanguagePicker';
import {uiText,interfaceLanguage} from '../language';
import {useEffect,useRef,useState,type FormEvent,type MouseEvent} from 'react';
import type {ConferenceCreate,ConferenceInfo} from '../../shared/conference';
import {RoomView,ShareControls} from './MeetingPanel';
import {MicrophoneIcon,MicrophoneLevels} from './Microphone';
import {conferenceApi,conferenceError,conferenceHome,conferencePath,invitationCode,listPoll,readableCode,roomPoll,useConferenceAccess,useConferenceQuery,type ConferenceAccess} from './conference-client';
import {useConferenceMedia} from './conference-media';
import {meetingRequest,MeetingRequestError} from './request';
import conferenceMark from '../../../public/icons/cloustra-octopus-32.png?inline';
import './conference.css';

type AuthActions={access:ConferenceAccess;onUnauthorized:()=>void};
const dateTime=()=>new Intl.DateTimeFormat(interfaceLanguage(),{dateStyle:'medium',timeStyle:'short'});
const statusText={scheduled:'已预约',open:'已开放',ended:'已结束'};
const phases={idle:'准备加入',joining:'正在接通…',connected:'已接通',reconnecting:'正在重连…','rejoin-required':'连接已中断'};

function LoginLink({code,pending=false}:{code:string;pending?:boolean}){
  return <a className="conference-button primary" href={'/account/?conference='+(code||'home')}>{pending?uiText('激活云舱账号'):uiText('登录云舱账号')}</a>;
}

function RequestError({message,retry}:{message:string;retry?:()=>void}){
  return <div className="conference-error" role="alert"><span>{uiText(message)}</span>{retry && <button type="button" onClick={retry}>{uiText('重试')}</button>}</div>;
}

function JoinByCode({disabled}:{disabled:boolean}){
  const [input,setInput]=useState(''),[error,setError]=useState('');
  function submit(event:FormEvent){
    event.preventDefault();
    if(disabled)return;
    const code=invitationCode(input,location.origin);
    if(!code){setError('请输入 9 位会议号，或粘贴本站的会议邀请链接。');return;}
    location.assign(conferencePath(code));
  }
  return <section className="conference-card">
    <h2>{uiText('加入会议')}</h2>
    <form onSubmit={submit}>
      <label>{uiText('会议号或邀请链接')}<input required autoComplete="off" placeholder={uiText('例如 123 456 789')} value={input} onChange={e=>{setInput(e.target.value);setError('');}}/></label>
      {error && <RequestError message={uiText(error)}/>}
      <button className="conference-button" disabled={disabled}>{uiText('加入会议')}</button>
    </form>
  </section>;
}

function conferenceTitle({title,titleSource,scheduledAt}:ConferenceInfo){
  if(titleSource==='custom')return title;
  const scheduled=scheduledAt!==null;
  const key=scheduled?'预约会议':'即时会议';
  // Older gateways only persisted the localized label. Match just the exact
  // historical defaults for this meeting type, never translate arbitrary input.
  if(titleSource==='default'||title===key||title===(scheduled?'Scheduled meeting':'Instant meeting'))return uiText(key);
  return title;
}

function CreateConference({access,onUnauthorized,disabled,supportsTitleSource}:{disabled:boolean;supportsTitleSource?:boolean}&AuthActions){
  const [scheduled,setScheduled]=useState(false),[when,setWhen]=useState(''),[title,setTitle]=useState('');
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const lock=useRef(false),attempt=useRef<{key:string;body:ConferenceCreate}|undefined>(undefined);
  const mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  async function create(event:FormEvent){
    event.preventDefault();
    if(lock.current||disabled)return;
    const scheduledAt=scheduled?new Date(when).getTime():null;
    if(scheduledAt!==null && (!Number.isFinite(scheduledAt)||scheduledAt<=Date.now()||scheduledAt>Date.now()+366*86400000)){setError('请选择一年内的未来时间。');return;}
    const subject=title.trim(),key=JSON.stringify({subject,scheduledAt});
    // A retry after switching languages must reuse the same request and label.
    if(attempt.current?.key!==key){
      const body:ConferenceCreate={requestId:crypto.randomUUID(),title:subject||uiText(scheduled?'预约会议':'即时会议'),scheduledAt};
      if(supportsTitleSource)body.titleSource=subject?'custom':'default';
      attempt.current={key,body};
    }
    lock.current=true;
    setBusy(true);
    setError('');
    try {
      const info=await meetingRequest<ConferenceInfo>(conferenceApi,{body:attempt.current.body,csrf:access.csrfToken});
      if(!/^\d{9}$/.test(info?.code))throw Error('创建结果待确认，请重新提交。');
      if(mounted.current)location.assign(conferencePath(info.code));
    } catch(e){
      if(!mounted.current)return;
      if(e instanceof MeetingRequestError && e.code==='MEETING_CREATE_RETRY')attempt.current=undefined;
      if(e instanceof MeetingRequestError && e.status===401)onUnauthorized();
      setError(conferenceError(e));
    } finally {if(mounted.current){lock.current=false;setBusy(false);}}
  }
  return <section className="conference-card">
    <h2>{uiText('发起会议')}</h2>
    <form onSubmit={create}>
      <div className="conference-switch" role="group" aria-label={uiText('开会时间')}>
        <button type="button" aria-pressed={!scheduled} disabled={busy||disabled} onClick={()=>{setScheduled(false);setError('');}}>{uiText('即时会议')}</button>
        <button type="button" aria-pressed={scheduled} disabled={busy||disabled} onClick={()=>{setScheduled(true);setError('');}}>{uiText('预约会议')}</button>
      </div>
      <label>{uiText('会议主题')}<input placeholder={scheduled?uiText('预约会议'):uiText('即时会议')} maxLength={120} value={title} disabled={disabled||busy} onChange={e=>setTitle(e.target.value)}/></label>
      {scheduled && <label>{uiText('开始时间')}<input type="datetime-local" required disabled={disabled||busy} value={when} onChange={e=>setWhen(e.target.value)}/></label>}
      {error && <RequestError message={uiText(error)}/>}
      <button className="conference-button primary" disabled={disabled||busy}>{busy?uiText('正在创建…'):scheduled?uiText('确认预约'):uiText('立即开会')}</button>
    </form>
  </section>;
}

function HostedConferences({onUnauthorized}:{onUnauthorized:()=>void}){
  const {data,error,reload}=useConferenceQuery<{meetings:ConferenceInfo[]}>('/mine',listPoll,onUnauthorized);
  const rooms=data?.meetings.filter(item=>item.state!=='ended');
  return <section className="conference-card conference-agenda">
    <header><h2>{uiText('我主持的会议')}</h2><button className="conference-text" onClick={reload}>{uiText('刷新')}</button></header>
    {error && <RequestError message={uiText(error)}/>}
    {rooms?.length?<ul>{rooms.map(room=><li key={room.code}><a href={conferencePath(room.code)}><span><strong>{conferenceTitle(room)}</strong><small>{room.scheduledAt?dateTime().format(room.scheduledAt):uiText('即时会议')} · {readableCode(room.code)}</small></span><span className={'conference-status '+room.state}>{uiText(statusText[room.state])}</span></a></li>)}</ul>:
      !error && <p className="conference-muted" role="status">{rooms?uiText('暂无待开始或进行中的会议。'):uiText('正在读取会议…')}</p>}
  </section>;
}

function Invite({code}:{code:string}){
  const [copied,setCopied]=useState(false),[fallback,setFallback]=useState('');
  const link=new URL(conferencePath(code),location.origin).href;
  async function copy(){
    try {await navigator.clipboard.writeText(link);setCopied(true);}
    catch {setFallback(link);}
  }
  return <div className="conference-invite">
    <span>{uiText('会议号 ')}<b>{readableCode(code)}</b></span>
    <button type="button" className="conference-text" onClick={copy}>{uiText('复制邀请链接')}</button>
    {copied && <small role="status">{uiText('链接已复制')}</small>}
    {fallback && <label>{uiText('邀请链接')}<input readOnly value={fallback}/></label>}
  </div>;
}

function DeviceSettings({media}:{media:ReturnType<typeof useConferenceMedia>}){
  const [devices,setDevices]=useState<MediaDeviceInfo[]>([]);
  const [error,setError]=useState('');
  useEffect(()=>{
    let closed=false;
    const read=async()=>{
      try {
        const list=await navigator.mediaDevices.enumerateDevices();
        if(!closed){setDevices(list);setError('');}
      } catch {if(!closed)setError('无法读取此浏览器的设备列表。');}
    };
    void read();
    navigator.mediaDevices?.addEventListener('devicechange',read);
    return ()=>{closed=true;navigator.mediaDevices?.removeEventListener('devicechange',read);};
  },[media.state.micEnabled,media.state.cameraEnabled]);
  const kinds=media.admission?.listenOnly?['audiooutput'] as const:['audioinput','videoinput','audiooutput'] as const;
  return <div className="conference-devices">
    {error && <p role="status">{uiText(error)}</p>}
    {kinds.map(kind=>{
      const list=devices.filter(device=>device.kind===kind && device.deviceId);
      return <label key={kind}>{kind==='audioinput'?uiText('麦克风'):kind==='videoinput'?uiText('摄像头'):uiText('扬声器')}
        <select disabled={!list.length} defaultValue="" onChange={event=>void media.session.switchDevice(kind,event.target.value)}>
          <option value="" disabled>{list.length?uiText('选择设备'):uiText('使用浏览器默认设备')}</option>
          {list.map((device,i)=><option key={device.deviceId} value={device.deviceId}>{device.label||uiText('设备 ')+(i+1)}</option>)}
        </select>
      </label>;
    })}
  </div>;
}

function Call({media,info}:{media:ReturnType<typeof useConferenceMedia>;info:ConferenceInfo}){
  const [settings,setSettings]=useState(false);
  const {state,session,admission}=media,room=state.room;
  const ready=state.phase==='connected',canPublish=ready && !admission?.listenOnly;
  return <MicrophoneLevels room={ready?room:undefined}><section className="conference-card conference-call" aria-label={uiText('会议室')}>
    {room && <RoomView room={room} roster={info.participants??admission?.roster}/>}
    {admission ? <>
      <p className="conference-connection" role="status" aria-label={uiText('会议连接状态')}>{uiText(phases[state.phase])}{ready && room?' · '+(1+room.remoteParticipants.size)+uiText(' 人'):''}</p>
      <div className="conference-controls">
        {!admission.listenOnly && <>
          <button disabled={!canPublish} aria-pressed={state.micEnabled} onClick={()=>void session.setMicrophone(!state.micEnabled)}>
            <MicrophoneIcon person={room?.localParticipant} decorative/>{state.micEnabled?uiText('关闭麦克风'):uiText('开启麦克风')}
          </button>
          <button disabled={!canPublish} aria-pressed={state.cameraEnabled} onClick={()=>void session.setCamera(!state.cameraEnabled)}>{state.cameraEnabled?uiText('关闭摄像头'):uiText('开启摄像头')}</button>
          <ShareControls session={session} state={state}/>
        </>}
        {state.audioBlocked && <button onClick={()=>void session.startAudio()}>{uiText('播放会议声音')}</button>}
        <button aria-expanded={settings} onClick={()=>setSettings(v=>!v)}>{uiText('设备设置')}</button>
        <button className="conference-danger" onClick={()=>media.leave()}>{uiText('离开会议')}</button>
      </div>
      {settings && <DeviceSettings media={media}/>}
    </>:<>
      <h2>{uiText('准备加入')}</h2>
      <p className="conference-muted">{uiText('摄像头默认关闭。加入后可开启视频或共享屏幕。')}</p>
      <div className="conference-controls">
        <button className="conference-button primary" disabled={media.busy} onClick={()=>void media.join(true)}>{uiText('开启麦克风进会')}</button>
        <button className="conference-button" disabled={media.busy} onClick={()=>void media.join(false)}>{uiText('不开启麦克风进会')}</button>
        {media.offerTakeover && <button disabled={media.busy} onClick={()=>void media.join(false,true)}>{uiText('转到此设备 · 关闭麦克风')}</button>}
      </div>
      {media.busy && <p role="status">{uiText('正在加入…')}</p>}
    </>}
    {(media.error||state.error) && <RequestError message={media.error||uiText(state.error)}/>}
  </section></MicrophoneLevels>;
}

function ConferenceRoom({code,access,onUnauthorized,onActiveChange}:{code:string;onActiveChange:(active:boolean)=>void}&AuthActions){
  const detail=useConferenceQuery<ConferenceInfo>('/'+code,roomPoll,onUnauthorized);
  const media=useConferenceMedia(code,access.csrfToken);
  const [action,setAction]=useState(''),[error,setError]=useState(''),[confirmEnd,setConfirmEnd]=useState(false);
  const locked=useRef(false),info=detail.data;
  const leave=media.leave;
  const inCall=!!media.admission || media.busy;
  useEffect(()=>{
    if(!inCall)return;
    onActiveChange(true);
    return ()=>{document.title=interfaceLanguage()==='en'?'Cloustra Meetings':'云舱会议 · Cloustra';onActiveChange(false);};
  },[inCall,onActiveChange]);
  const language=interfaceLanguage();
  useEffect(()=>{if(inCall)document.title=uiText('云舱会议中 · Cloustra');},[inCall,language]);
  useEffect(()=>{if(info?.state!=='open')leave();},[info?.state,leave]);
  async function change(kind:'open'|'end'){
    if(!info || locked.current)return;
    locked.current=true;
    detail.invalidate();
    setAction(kind);
    setError('');
    try {
      const path=conferenceApi+'/'+code+'/'+kind;
      if(kind==='end'){
        await meetingRequest(path,{csrf:access.csrfToken,body:{}});
        detail.apply({...info,state:'ended',participants:[]});
        setConfirmEnd(false);
      } else {
        const opened=await meetingRequest<ConferenceInfo>(path,{csrf:access.csrfToken,body:{}});
        detail.apply(opened);
      }
    } catch(e){
      if(e instanceof MeetingRequestError && e.status===401)onUnauthorized();
      setError(conferenceError(e));
      detail.reload();
    } finally {locked.current=false;setAction('');}
  }
  return <>
    {detail.error && <RequestError message={detail.error} retry={detail.reload}/>}
    {!info && !detail.error && <p role="status">{uiText('正在读取会议…')}</p>}
    {info && <>
      <div className="conference-title"><span className={'conference-status '+info.state}>{uiText(statusText[info.state])}</span><h1>{conferenceTitle(info)}</h1>
        {info.scheduledAt && <p>{uiText('预约时间 · ')}{dateTime().format(info.scheduledAt)}</p>}
        <Invite code={code}/>
      </div>
      {info.state==='open'?<Call media={media} info={info}/>:<section className="conference-card">
        <h2>{info.state==='ended'?uiText('会议已结束'):uiText('会议尚未开始')}</h2>
        {info.state==='ended'?<a className="conference-text" href={conferenceHome}>{uiText('返回会议首页')}</a>:
          info.isHost?<button className="conference-button primary" disabled={!!action} onClick={()=>void change('open')}>{action==='open'?uiText('正在开放…'):uiText('开始会议')}</button>:
            <p className="conference-muted">{uiText('主持人开始会议后，此处会显示入会选项。')}</p>}
      </section>}
      {info.isHost && info.state!=='ended' && <section className="conference-host">
        {confirmEnd?<><strong>{info.state==='scheduled'?uiText('取消这场预约？'):uiText('结束所有人的会议？')}</strong><button className="conference-button conference-danger" disabled={!!action} onClick={()=>void change('end')}>{uiText('确定')}{info.state==='scheduled'?uiText('取消预约'):uiText('结束会议')}</button><button className="conference-text" disabled={!!action} onClick={()=>setConfirmEnd(false)}>{uiText('返回')}</button></>:
          <button className="conference-text conference-danger" disabled={!!action} onClick={()=>setConfirmEnd(true)}>{info.state==='scheduled'?uiText('取消预约'):uiText('结束会议')}</button>}
      </section>}
      {error && <RequestError message={uiText(error)}/>}
    </>}
  </>;
}

export function ConferenceApp(){
  const [inCall,setInCall]=useState(false);
  function goHome(event:MouseEvent<HTMLAnchorElement>){
    if(!inCall || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)return;
    if(!window.confirm(uiText('返回会议首页会离开当前会议。确定离开吗？')))event.preventDefault();
  }
  const code=/^\/social\/conferences\/(\d{9})\/?$/.exec(location.pathname)?.[1]??'';
  const {result,error,retry}=useConferenceAccess(),access=result?.access;
  const pending=access?.account.activation==='pending',enabled=!!result?.enabled;
  return <div className="conference-app">
    <header className="conference-bar">
      <a href={conferenceHome} onClick={goHome} className="conference-brand"><img src={conferenceMark} width="32" height="32" alt="" onError={event=>{event.currentTarget.hidden=true;}}/>{uiText('云舱会议')}</a>
      {!code&&!window.cloustraCommunity&&<LanguagePicker/>}
      {code && <a className="conference-text" href={conferenceHome} onClick={goHome}>{uiText('会议首页')}</a>}
    </header>
    <main key={access?.account.id??'signed-out'}>
      {(!code || !access || !enabled) && <div className="conference-title"><h1>{code?uiText('加入会议'):uiText('会议中心')}</h1>
        {code?<p>{uiText('会议号 · ')}{readableCode(code)}</p>:enabled?<p>{uiText('发起或预约会议，通过会议号或链接邀请参会。')}</p>:null}
      </div>}
      {error && <RequestError message={uiText(error)} retry={retry}/>}
      {!result && !error && <p role="status">{uiText('正在检查账号…')}</p>}
      {result && (!access || pending) && <section className="conference-card conference-auth">
        <div><h2>{pending?uiText('账号待激活'):uiText('登录后即可参会')}</h2><p className="conference-muted">{pending?uiText('激活后即可发起和加入会议。'):code?uiText('登录后会回到这场会议。'):uiText('使用云舱账号发起、预约或加入会议。')}</p></div>
        <LoginLink code={code} pending={pending}/>
      </section>}
      {result && access && !pending && !enabled && <p className="conference-error" role="status">{uiText('会议服务尚未启用。')}</p>}
      {!code && result && <div className="conference-grid">
        {access && !pending && <CreateConference access={access} supportsTitleSource={result.supportsTitleSource} disabled={!enabled} onUnauthorized={retry}/>}
        <JoinByCode disabled={!!access && !pending && !enabled}/>
        {enabled && <HostedConferences onUnauthorized={retry}/>}
      </div>}
      {code && access && enabled && <ConferenceRoom code={code} access={access} onUnauthorized={retry} onActiveChange={setInCall}/>}
    </main>
  </div>;
}
