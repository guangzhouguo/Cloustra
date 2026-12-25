import {createContext,useCallback,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import type {SocialConversation} from '../../shared/account-social';
import type {MeetingJoin,MeetingKind,MeetingSummary} from '../../shared/meetings';
import {meetingMediaUrl} from './endpoint';
import {MeetingSession} from './session';
import {meetingRequest,MeetingRequestError,screenControl} from './request';
const message=(e:unknown)=>e instanceof Error?e.message:'会议操作未完成，请重试。';
const initialMeeting=()=>/^\/social\/meet\/([a-f0-9-]{36})\/?$/i.exec(location.pathname)?.[1]??'';
interface Value {enabled:boolean;meetings:MeetingSummary[];selected?:MeetingSummary;state:ReturnType<MeetingSession['snapshot']>;session:MeetingSession;busy:boolean;error:string;startError?:{threadId:string;message:string};open:boolean;actorId:string;leaseId:string;conversations:SocialConversation[];start:(threadId:string,kind:MeetingKind)=>void;inspect:(m:MeetingSummary)=>void;join:(microphoneOn:boolean,takeover?:boolean)=>void;leave:()=>void;end:()=>void;setOpen:(value:boolean)=>void;copyLink:()=>void}
const Context=createContext<Value|null>(null);
export const useMeetings=()=>{const value=useContext(Context);if(!value)throw Error('Missing meeting provider');return value;};
export function MeetingProvider({actorId,csrf,conversations,children}:{actorId:string;csrf:()=>string;conversations:SocialConversation[];children:ReactNode}){
 const [session]=useState(()=>new MeetingSession()),[state,setState]=useState(session.snapshot()),[enabled,setEnabled]=useState(false),[meetings,setMeetings]=useState<MeetingSummary[]>([]),[selected,setSelected]=useState<MeetingSummary>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[open,setOpen]=useState(!!initialMeeting()),[leaseId,setLeaseId]=useState('');
 const [startError,setStartError]=useState<Value['startError']>();
 const auth=useRef({actorId,csrf});auth.current={actorId,csrf};const chosen=useRef(selected);chosen.current=selected;const lease=useRef(leaseId);lease.current=leaseId;const device=useRef(crypto.randomUUID()),operation=useRef(0),locked=useRef(false),creating=useRef<{threadId:string;kind:MeetingKind;id:string}|undefined>(undefined),joining=useRef<{meetingId:string;takeover:boolean;id:string}|undefined>(undefined);
 const refresh=useCallback(async(identity:string,signal?:AbortSignal)=>{const result=await meetingRequest<{meetings:MeetingSummary[]}>('',{signal});if(auth.current.actorId!==identity||signal?.aborted)return;setMeetings(result.meetings);const current=chosen.current;if(!current)return;const fresh=result.meetings.find(m=>m.id===current.id);if(fresh){setSelected(old=>old?.id===fresh.id?fresh:old);return;}try{const detail=await meetingRequest<MeetingSummary>('/'+current.id,{signal});if(auth.current.actorId===identity&&!signal?.aborted)setSelected(old=>old?.id===detail.id?detail:old);}catch(e){if(auth.current.actorId===identity&&!signal?.aborted&&e instanceof MeetingRequestError&&[401,403,404].includes(e.status)){void session.leave();lease.current='';setLeaseId('');setError(message(e));setSelected(old=>old?.id===current.id?{...old,state:'ended'}:old);}}},[session]);
 useEffect(()=>session.subscribe(setState),[session]);
 useEffect(()=>{
  let stopped=false;const abort=new AbortController(),identity=actorId;++operation.current;locked.current=false;creating.current=undefined;joining.current=undefined;setLeaseId('');lease.current='';setSelected(undefined);setMeetings([]);setEnabled(false);setBusy(false);setError('');setStartError(undefined);void session.leave();
  const update=async()=>{if(!identity||stopped)return;try{const cap=await meetingRequest<{enabled:boolean}>('/capabilities',{signal:abort.signal});if(stopped||auth.current.actorId!==identity)return;setEnabled(cap.enabled);if(!cap.enabled)return;await refresh(identity,abort.signal);const id=initialMeeting();if(id&&!chosen.current){const m=await meetingRequest<MeetingSummary>('/'+id,{signal:abort.signal});if(!stopped&&auth.current.actorId===identity){setSelected(m);setOpen(true);}}}catch(e){if(!stopped){if(e instanceof MeetingRequestError&&e.status===401){void session.leave();setLeaseId('');}if(initialMeeting())setError(message(e));}}};
  void update();const timer=setInterval(()=>void update(),3000),focus=()=>void update();window.addEventListener('focus',focus);window.addEventListener('online',focus);
  return()=>{stopped=true;abort.abort();clearInterval(timer);window.removeEventListener('focus',focus);window.removeEventListener('online',focus);void session.dispose();};
 },[actorId,session,refresh]);
 useEffect(()=>{if(!leaseId||!selected)return;const identity=actorId,id=selected.id;let stopped=false;const heartbeat=async()=>{try{await meetingRequest('/'+id+'/heartbeat',{body:{leaseId},csrf:auth.current.csrf()});}catch(e){if(!stopped&&identity===auth.current.actorId){if(e instanceof MeetingRequestError&&[401,403,409].includes(e.status)){void session.leave();setLeaseId('');}setError(message(e));}}};const timer=setInterval(()=>void heartbeat(),15000);return()=>{stopped=true;clearInterval(timer);};},[leaseId,selected?.id,actorId,session]);
 useEffect(()=>{if(state.phase!=='rejoin-required'||!lease.current)return;const id=chosen.current?.id,old=lease.current;lease.current='';setLeaseId('');joining.current=undefined;setError(state.error);if(id)void meetingRequest('/'+id+'/leave',{body:{leaseId:old},csrf:auth.current.csrf()}).catch(()=>{});},[state.phase,state.error]);
 useEffect(()=>{if(selected?.state==='ended'&&lease.current){void session.leave();setLeaseId('');}},[selected?.state,session]);
 const run=async(fn:(identity:string,generation:number)=>Promise<void>,onError=(e:unknown)=>setError(message(e)))=>{if(locked.current)return;locked.current=true;setBusy(true);setError('');const identity=auth.current.actorId,generation=operation.current;try{await fn(identity,generation);}catch(e){if(identity===auth.current.actorId&&generation===operation.current)onError(e);}finally{if(generation===operation.current){locked.current=false;setBusy(false);}}};
 const start=(threadId:string,kind:MeetingKind)=>{
  if(lease.current){setError('请先离开当前会议，再发起新的会议。');setOpen(true);return;}
  const active=meetings.find(m=>m.threadId===threadId);
  if(active){inspect(active);return;}
  void run(async(identity,generation)=>{
   setStartError(undefined);
   const prior=creating.current;
   const attempt=prior?.threadId===threadId&&prior.kind===kind?prior:{threadId,kind,id:crypto.randomUUID()};
   creating.current=attempt;
   try{
    const m=await meetingRequest<MeetingSummary>('',{body:{threadId,kind,requestId:attempt.id},csrf:auth.current.csrf()});
    if(typeof m?.id!=='string')throw Error('Missing meeting receipt');
    if(identity!==auth.current.actorId||generation!==operation.current)return;
    creating.current=undefined;
    setSelected(m);
    setMeetings(old=>[m,...old.filter(x=>x.id!==m.id)]);
    setOpen(true);
   }catch(error){
    if(error instanceof MeetingRequestError&&error.code==='MEETING_CREATE_RETRY'&&creating.current===attempt)creating.current=undefined;
    throw error;
   }
  },error=>setStartError({threadId,message:error instanceof MeetingRequestError?error.message:'发起结果待确认，请重试同一个会议按钮。'}));
 };
 const inspect=(m:MeetingSummary)=>{if(lease.current&&chosen.current?.id!==m.id){setError('请先离开当前会议，再加入另一场会议。');setOpen(true);return;}setSelected(m);setError('');setOpen(true);};
 const join=(microphoneOn:boolean,takeover=false)=>{const m=chosen.current;if(!m||lease.current)return;void run(async(identity,generation)=>{
   const old=joining.current;
   const attempt=old?.meetingId===m.id&&old.takeover===takeover?old:{meetingId:m.id,takeover,id:crypto.randomUUID()};
   joining.current=attempt;
   const csrf=auth.current.csrf();
   const joined=await meetingRequest<MeetingJoin>('/'+m.id+'/join',{body:{requestId:attempt.id,deviceInstanceId:device.current+':'+attempt.id,listenOnly:false,takeover},csrf});
   // The admission receipt is now known. A later media failure releases this
   // lease, so the next manual join must not replay the revoked admission.
   if(joining.current===attempt)joining.current=undefined;
   const leaveAdmission=()=>meetingRequest('/'+m.id+'/leave',{body:{leaseId:joined.leaseId},csrf}).catch(()=>{});
   if(identity!==auth.current.actorId||generation!==operation.current){void leaveAdmission();return;}
   lease.current=joined.leaseId;setLeaseId(joined.leaseId);setSelected(joined.meeting);
   try{await session.join({...joined,serverUrl:meetingMediaUrl(joined.serverUrl,location.href)},microphoneOn,screenControl('/'+m.id,joined.leaseId,csrf));}
   catch(e){if(lease.current===joined.leaseId){lease.current='';setLeaseId('');}await leaveAdmission();throw e;}
   if(identity===auth.current.actorId&&generation===operation.current)await refresh(identity);
  });};
 const leave=()=>{const id=chosen.current?.id,oldLease=lease.current,identity=auth.current.actorId,token=auth.current.csrf();++operation.current;locked.current=false;setBusy(false);lease.current='';setLeaseId('');joining.current=undefined;void session.leave();if(id&&oldLease)void meetingRequest('/'+id+'/leave',{body:{leaseId:oldLease},csrf:token}).then(()=>refresh(identity)).catch(e=>{if(identity===auth.current.actorId)setError('已停止本页通话；'+message(e));});};
 const end=()=>{const m=chosen.current;if(!m)return;void run(async(identity)=>{await meetingRequest('/'+m.id+'/end',{body:{},csrf:auth.current.csrf()});leave();setSelected({...m,state:'ended'});await refresh(identity);});};
 const copyLink=()=>{if(!selected)return;const link=new URL('/social/meet/'+selected.id,location.origin).href;void navigator.clipboard.writeText(link).then(()=>setError('会议链接已复制。')).catch(()=>setError('请复制会议地址：'+link));};
 return <Context.Provider value={{enabled,meetings,selected,state,session,busy,error,startError,open,actorId,leaseId,conversations,start,inspect,join,leave,end,setOpen,copyLink}}>{children}</Context.Provider>;
}
