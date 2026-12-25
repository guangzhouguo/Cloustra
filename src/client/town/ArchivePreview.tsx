import {memo,useEffect,useRef,useState} from 'react';
import Markdown from 'react-markdown';
import {sessionAgents,type AppWorkspaceSession} from '../../shared/agent-workspace';
import type {SessionItem} from '../../shared/types';
import type {SessionSyncResponse} from '../../shared/session-sync';
import {apiGet,captureAccessCheck} from '../api';
import {Icon} from '../icons';
import {interfaceLanguage,uiText} from '../language';
import {applySessionSync} from '../session-sync';
import {workspaceSessionCache} from '../workspace-session-cache';
import {CachedImage} from '../CachedImage';
import {syncedImageUrl} from '../SyncedImages';

export function archiveAgent(session:AppWorkspaceSession){
 return session.agent==='deepseek'?uiText('房间主会话'):sessionAgents[session.agent].name;
}

export function archiveDate(value:string,part:'date'|'long'|'time'){
 const date=new Date(value);
 if(!Number.isFinite(date.getTime()))return '';
 const day:Intl.DateTimeFormatOptions=part==='time'?{}:{month:'short',day:'numeric',
  ...(part==='long'||date.getFullYear()!==new Date().getFullYear()?{year:'numeric'}:{})};
 const clock:Intl.DateTimeFormatOptions=part==='date'?{}:{hour:'2-digit',minute:'2-digit',hourCycle:'h23'};
 return date.toLocaleString(interfaceLanguage(),{...day,...clock});
}

function latestExchange(items:SessionItem[]){
 // Never render sourceText, hidden tool activity or executable message controls.
 const messages=items.filter(item=>(item.role==='user'||item.role==='assistant'&&item.assistantPhase!=='commentary')&&
  (item.text.trim()||item.images?.length||item.hasUnshownAttachments));
 const question=messages.findLast(item=>item.role==='user');
 const reply=messages.findLast(item=>item.role==='assistant');
 return {question,reply:reply&&(!question||messages.indexOf(reply)>messages.indexOf(question))?reply:undefined};
}

function excerpt(item:SessionItem){
 const text=item.text.trim();
 return text.length>4000?text.slice(0,4000)+'…':text||uiText('附件');
}

// Markdown in a preview is inert. Only a host-projected session thumbnail
// may load, never a URL found in the message, a file link or an embed.
const ArchiveReply=memo(function ArchiveReply({item,showImage}:{item:SessionItem;showImage:boolean}){
 const photo=item.images?.find(image=>image.thumbnail&&!image.unavailable&&syncedImageUrl(image.url));
 const url=syncedImageUrl(photo?.url);
 const [failed,setFailed]=useState('');
 return <div className="ax-reply" dir="auto">
  {url&&showImage&&failed!==url&&<CachedImage src={url+'?quality=thumbnail'} alt={photo?.name||uiText('图片')}
   loading="lazy" decoding="async" draggable={false} onError={()=>setFailed(url)}/>}
  <Markdown skipHtml disallowedElements={['a']} unwrapDisallowed
   components={{img:({alt})=>url?null:<span>{alt||uiText('图片')}</span>}}>{excerpt(item)}</Markdown>
 </div>;
});

// Read only the current row. An automatic selection must not activate the
// conversation, write an offline copy or acknowledge an unread reply.
export function ArchivePreview({session,online,active}:{session:AppWorkspaceSession;online:boolean;active:boolean}){
 const area=useRef<HTMLDivElement>(null);
 const [visible,setVisible]=useState(false);
 const [snapshot,setSnapshot]=useState<ReturnType<typeof latestExchange>|null>();
 useEffect(()=>{
  const element=area.current!;
  const detect=()=>setVisible(!!element.clientWidth);
  const observer=new ResizeObserver(detect);
  detect();observer.observe(element);
  return ()=>observer.disconnect();
 },[]);
 const {id,nativeThreadId,projectId,agent,executionDriver,updatedAt}=session;
 useEffect(()=>{
  if(!visible||!active)return;
  const controller=new AbortController(),{signal}=controller;
  const check=captureAccessCheck(signal);
  const read=async()=>{
   const thread=nativeThreadId??id;
   const cached=executionDriver?undefined:workspaceSessionCache(nativeThreadId?undefined:agent).peek(thread,false);
   const matches=(workspace?:{sessionId:string;projectId:string})=>!workspace||workspace.sessionId===id&&workspace.projectId===projectId;
   if(cached?.session.provider===agent&&cached.session.id===thread&&cached.session.updatedAt===updatedAt&&matches(cached.workspace)){
    setSnapshot(latestExchange(cached.items));return;
   }
   if(!online||agent==='codex'&&!nativeThreadId&&!executionDriver){setSnapshot(null);return;}
   setSnapshot(undefined);
   const result=await apiGet<SessionSyncResponse>('/api/workspace/sessions/'+encodeURIComponent(id)+'/sync?limit=32',signal);
   check();
   const {detail}=applySessionSync(null,result,thread,agent);
   setSnapshot(matches(detail.workspace)?latestExchange(detail.items):null);
  };
  // Skip intermediate rows while typing or paging quickly.
  const timer=setTimeout(()=>{void read().catch(()=>{if(!signal.aborted)setSnapshot(null);});},100);
  return ()=>{clearTimeout(timer);controller.abort();};
 },[visible,active,online,id,nativeThreadId,projectId,agent,executionDriver,updatedAt]);
 const {question,reply}=snapshot??{};
 return <div ref={area} className="ax-chatbody">
  {!question&&!reply&&<div className="ax-empty" role="status">{snapshot===undefined?uiText('正在读取…'):snapshot===null?
    uiText('无法预览，请打开完整会话查看。'):uiText('暂无可预览的消息。')}</div>}
  {question&&<div className="ax-question" dir="auto">{excerpt(question)}</div>}
  {reply&&<>
   <div className="ax-assistant"><span className="ax-agent"><Icon name="terminal"/></span>{archiveAgent(session)}
    {reply.timestamp&&<time dateTime={reply.timestamp}>{archiveDate(reply.timestamp,'time')}</time>}</div>
   <ArchiveReply item={reply} showImage={online&&active&&visible}/>
  </>}
 </div>;
}
