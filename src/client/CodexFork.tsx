import {uiText} from './language';
import {useEffect,useRef,useState} from 'react';
import type {ForkedSession} from '../shared/codex-workspace';
import {apiPost,ApiResponseError,errorText} from './api';
import {Icon} from './icons';

export function validateForkedSession(sourceId:string,value:unknown):ForkedSession {
  const result=value as ForkedSession;
  if(!result||result.forkedFromId!==sourceId||typeof result.id!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(result.id)||result.id===sourceId||typeof result.title!=='string'||typeof result.cwd!=='string'||!(result.projectId===null||typeof result.projectId==='string'))throw Error('分支返回结果未确认，请刷新会话列表核对。');
  return result;
}
export function useCodexFork(threadId:string|null,onCreated:(result:ForkedSession)=>void){
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState<{threadId:string;text:string}|null>(null);
  const attempts=useRef(new Map<string,string>()),lock=useRef(false),current=useRef(threadId),mounted=useRef(true);current.current=threadId;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const fork=async()=>{
    if(!threadId||lock.current)return;const source=threadId;lock.current=true;setBusy(true);setNotice(null);
    if(!attempts.current.has(source))attempts.current.set(source,crypto.randomUUID());
    try{
      const result=validateForkedSession(source,await apiPost(`/api/apps/codex/sessions/${encodeURIComponent(source)}/fork`,{requestId:attempts.current.get(source)},60000));
      attempts.current.delete(source);
      if(mounted.current&&current.current===source){onCreated(result);setNotice({threadId:result.id,text:result.warning??'已创建会话分支，可在新会话继续。'});}
    }catch(reason){if(mounted.current)setNotice({threadId:source,text:reason instanceof ApiResponseError&&(reason.status===404||reason.status===501)?'主机尚不支持会话分支，请更新 云舱及 Codex 后重试。':errorText(reason)});}
    finally{lock.current=false;if(mounted.current)setBusy(false);}
  };
  return {busy,notice:notice?.threadId===threadId?notice.text:'',fork};
}
export function CodexForkButton({online,busy,onFork}:{online:boolean;busy:boolean;onFork:()=>void}){
  return <button className="button" type="button" disabled={!online||busy} title={uiText('继承已有对话，创建并打开一个独立的 Codex 会话')} onClick={onFork}><Icon name="copy" size={14}/>{busy?uiText('正在创建分支…'):uiText('创建会话分支')}</button>;
}
