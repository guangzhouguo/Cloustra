import {useCallback, useEffect, useRef, useState} from 'react';
import {meetingRequest, MeetingRequestError} from './request';
import {ACCOUNT_CHANGE} from '../account-devices';
import type {ConferenceInfo} from '../../shared/conference';
import {conferenceHomePath} from '../../shared/conference-route';

export const conferenceHome=conferenceHomePath;
export const conferenceApi='/conferences';
export const conferencePath=(code:string)=>conferenceHome+code;
export const readableCode=(code:string)=>code.match(/.{1,3}/g)?.join(' ')??code;
export const conferenceError=(error:unknown)=>error instanceof MeetingRequestError?error.message:
  error instanceof Error && error.name==='Error'?error.message:'连接未完成，请检查网络后重试。';
export const accessLost=(error:unknown)=>error instanceof MeetingRequestError && [401,403,404].includes(error.status);

export function invitationCode(input:string,origin:string):string|null {
  const value=input.trim();
  if(/^\d{9}$/.test(value))return value;
  if(/^\d{3}([ -])\d{3}\1\d{3}$/.test(value))return value.replace(/[ -]/g,'');
  try {
    const url=new URL(value),page=new URL(origin);
    // Development entries use a separate HTTPS port on the same gateway hostname.
    // Extract only the number; all navigation and API requests stay on the current entry.
    const sameGateway=url.protocol==='https:' && page.protocol==='https:' && url.hostname===page.hostname;
    if(url.username || url.password || (url.origin!==page.origin && !sameGateway))return null;
    return /^\/social\/conferences\/(\d{9})\/?$/.exec(url.pathname)?.[1]??null;
  } catch {return null;}
}

export interface ConferenceAccess {account:{id:string; activation?:'pending'|'active'}; csrfToken:string}
interface ConferenceCapabilities {enabled:boolean;maxParticipants:number;supportsTitleSource?:boolean}
interface Bootstrap extends ConferenceCapabilities {access:ConferenceAccess|null}

export function useConferenceAccess(){
  const [result,setResult]=useState<Bootstrap>(), [error,setError]=useState('');
  const [version,setVersion]=useState(0);
  const retry=useCallback(()=>setVersion(v=>v+1),[]);
  useEffect(()=>{
    const abort=new AbortController();
    let inFlight=false;
    async function refresh(){
      if(inFlight || abort.signal.aborted)return;
      inFlight=true;
      const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(15000)]);
      let verifiedId:string|undefined;
      try {
        const access=await meetingRequest<ConferenceAccess>(conferenceApi+'/session',{signal});
        if(!access?.account?.id || !access.csrfToken)throw Error('当前云端尚未提供会议账号入口。');
        if(abort.signal.aborted)return;
        verifiedId=access.account.id;
        setResult(prior=>prior?.access && (prior.access.account.id!==access.account.id || prior.access.csrfToken!==access.csrfToken)?undefined:prior);
        const capabilities=access.account.activation==='pending'?{enabled:false,maxParticipants:0}:
          await meetingRequest<ConferenceCapabilities>(conferenceApi+'/capabilities',{signal});
        if(!abort.signal.aborted){setResult({access,...capabilities});setError('');}
      } catch(e){
        if(abort.signal.aborted)return;
        if(e instanceof MeetingRequestError && e.status===401){
          setResult({access:null,enabled:false,maxParticipants:0});
          setError('');
        } else {
          setResult(prior=>accessLost(e) || (verifiedId && prior?.access?.account.id!==verifiedId)?undefined:prior);
          setError(conferenceError(e));
        }
      } finally {inFlight=false;}
    }
    const resume=()=>{if(!document.hidden)void refresh();};
    const changed=(event:StorageEvent)=>{
      if(event.key!==ACCOUNT_CHANGE)return;
      abort.abort();
      setResult(undefined);
      setError('');
      retry();
    };
    void refresh();
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('pageshow',resume);
    window.addEventListener('focus',resume);
    window.addEventListener('storage',changed);
    return ()=>{
      abort.abort();
      document.removeEventListener('visibilitychange',resume);
      window.removeEventListener('pageshow',resume);
      window.removeEventListener('focus',resume);
      window.removeEventListener('storage',changed);
    };
  },[version,retry]);
  return {result,error,retry};
}

export function useConferenceQuery<T>(path:string,poll:(value:T)=>number,onUnauthorized:()=>void) {
  const [data,setData]=useState<T>(),[error,setError]=useState('');
  const [version,setVersion]=useState(0),generation=useRef(0);
  const invalidate=useCallback(()=>{++generation.current;},[]);
  const reload=useCallback(()=>{invalidate();setVersion(v=>v+1);},[invalidate]);
  const apply=useCallback((value:T)=>{invalidate();setData(value);setError('');},[invalidate]);
  useEffect(()=>{
    const abort=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined, running=false, failures=0;
    let delay=0;
    const refresh=async()=>{
      if(running || abort.signal.aborted)return;
      clearTimeout(timer);
      running=true;
      const ticket=generation.current;
      try {
        const value=await meetingRequest<T>(conferenceApi+path,{signal:AbortSignal.any([abort.signal,AbortSignal.timeout(15000)])});
        delay=poll(value);
        failures=0;
        if(!abort.signal.aborted && ticket===generation.current){setData(value);setError('');}
      } catch(e) {
        if(abort.signal.aborted)return;
        delay=accessLost(e)?0:Math.min(30000,5000*2**Math.min(failures++,3));
        if(ticket===generation.current){
          setError(conferenceError(e));
          if(accessLost(e))setData(undefined);
          if(e instanceof MeetingRequestError && e.status===401)onUnauthorized();
        }
      } finally {
        running=false;
        if(!abort.signal.aborted && delay && !document.hidden)timer=setTimeout(refresh,delay);
      }
    };
    const resume=()=>{
      clearTimeout(timer);
      if(!document.hidden)void refresh();
    };
    void refresh();
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('online',resume);
    return ()=>{abort.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',resume);window.removeEventListener('online',resume);};
  },[path,poll,onUnauthorized,version]);
  return {data,error,reload,invalidate,apply};
}

export const roomPoll=(info:ConferenceInfo)=>info.state==='ended'?0:info.state==='scheduled'?5000:10000;
export const listPoll=()=>0;
