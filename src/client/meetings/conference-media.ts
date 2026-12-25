import {useCallback,useEffect,useRef,useState} from 'react';
import type {MeetingJoin} from '../../shared/meetings';
import {conferenceApi,conferenceError} from './conference-client';
import {meetingMediaUrl} from './endpoint';
import {meetingRequest,MeetingRequestError,screenControl} from './request';
import {MeetingSession} from './session';

interface Admission {id:string;listenOnly:boolean;roster:MeetingJoin['meeting']['participants']}

export function useConferenceMedia(code:string,csrf:string) {
  const base=conferenceApi+'/'+code;
  const [session]=useState(()=>new MeetingSession());
  const [state,setState]=useState(session.snapshot());
  const [admission,setAdmission]=useState<Admission>(), [busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[offerTakeover,setOfferTakeover]=useState(false);
  const active=useRef<Admission|undefined>(undefined),operation=useRef(0),joining=useRef(false);
  const pending=useRef<{takeover:boolean;id:string}|undefined>(undefined);
  const release=useCallback((id:string,keepalive:boolean)=>{
    if(keepalive){
      return fetch('/api/account/meetings'+base+'/leave',{
        method:'POST',keepalive:true,credentials:'same-origin',redirect:'error',
        headers:{'Content-Type':'application/json','X-Cloustra-Account-CSRF':csrf},body:JSON.stringify({leaseId:id}),
      }).then(()=>undefined);
    }
    return meetingRequest(base+'/leave',{csrf,body:{leaseId:id}});
  },[base,csrf]);

  const leave=useCallback((keepalive=false)=>{
    const previous=active.current;
    const ticket=++operation.current;
    active.current=undefined;
    pending.current=undefined;
    joining.current=false;
    setAdmission(undefined);
    setBusy(false);
    setOfferTakeover(false);
    setError('');
    void session.leave();
    if(previous)void release(previous.id,keepalive).catch(e=>{
      if(!keepalive && ticket===operation.current)setError('已停止本页通话。'+conferenceError(e));
    });
  },[release,session]);
  useEffect(()=>{
    const unsubscribe=session.subscribe(setState),stop=()=>leave(true);
    window.addEventListener('pagehide',stop);
    return ()=>{window.removeEventListener('pagehide',stop);unsubscribe();stop();};
  },[session,leave]);
  useEffect(()=>{
    if(state.phase==='rejoin-required' && active.current){
      leave();
      setError(state.error);
    }
  },[state.phase,state.error,leave]);
  useEffect(()=>{
    if(!admission)return;
    const id=admission.id,abort=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function beat(){
      try {
        await meetingRequest(base+'/heartbeat',{csrf,body:{leaseId:id},signal:AbortSignal.any([abort.signal,AbortSignal.timeout(10000)])});
      } catch(e) {
        if(abort.signal.aborted || active.current!==admission)return;
        if(e instanceof MeetingRequestError && [401,403,404,409].includes(e.status)){leave();setError(conferenceError(e));return;}
      }
      if(!abort.signal.aborted && active.current===admission)timer=setTimeout(beat,15000);
    }
    timer=setTimeout(beat,15000);
    return ()=>{abort.abort();clearTimeout(timer);};
  },[admission,base,csrf,leave]);

  async function join(microphoneOn:boolean,takeover=false){
    if(joining.current || active.current)return;
    const ticket=++operation.current;
    joining.current=true;
    setBusy(true);
    setError('');
    setOfferTakeover(false);
    const prior=pending.current;
    const attempt=prior?.takeover===takeover?prior:{takeover,id:crypto.randomUUID()};
    pending.current=attempt;
    try {
      const receipt=await meetingRequest<MeetingJoin>(base+'/join',{csrf,body:{
        requestId:attempt.id,deviceInstanceId:attempt.id,listenOnly:false,takeover,
      }});
      if(ticket!==operation.current){void release(receipt.leaseId,true).catch(()=>{});return;}
      pending.current=undefined;
      active.current={id:receipt.leaseId,listenOnly:receipt.listenOnly,roster:receipt.meeting.participants};
      setAdmission(active.current);
      await session.join({...receipt,serverUrl:meetingMediaUrl(receipt.serverUrl,location.href)},microphoneOn,screenControl(base,receipt.leaseId,csrf));
    } catch(e){
      if(ticket!==operation.current)return;
      if(e instanceof MeetingRequestError)pending.current=undefined;
      const previous=active.current;
      active.current=undefined;
      setAdmission(undefined);
      if(previous){void session.leave();await release(previous.id,false).catch(()=>{});}
      if(ticket!==operation.current)return;
      const msg=conferenceError(e);
      setOfferTakeover(e instanceof MeetingRequestError && e.status===409 && /另一页面|其他设备|另一台|转到此设备/.test(msg));
      setError(msg);
    } finally {
      if(ticket===operation.current){joining.current=false;setBusy(false);}
    }
  }
  return {session,state,admission,busy,error,offerTakeover,join,leave};
}
