import React from 'react';
import {createRoot} from 'react-dom/client';
import {SessionConversation} from '../../src/client/SessionConversation';
import {offlineSession} from '../../src/client/cloud-session';
import {SessionCache} from '../../src/client/session-cache';
import {SessionRepository} from '../../src/client/session-repository';
import {attachWorkspaceLive,onWorkspaceLiveReady,watchWorkspaceLive} from '../../src/client/workspace-live-client';

const root=createRoot(document.getElementById('root')!);
const id='11111111-1111-4111-8111-111111111111';
const socket=new WebSocket('ws://127.0.0.1:'+Number(new URLSearchParams(location.search).get('port'))+'/events','cloustra-body-v1');
const detail=offlineSession({id,title:'Demo'});
detail.historyPage={hasMore:true,before:'previous'};
detail.items=Array.from({length:99},(_,i)=>({id:String(i),turnId:'prev',kind:'agentMessage',role:'assistant',timestamp:null,text:'已存历史记录 '+i}));
const recent=new SessionRepository({
 read:async()=>({type:'snapshot',cursor:'one',detail}),
 onLiveReady:callback=>onWorkspaceLiveReady(callback,'body'),
 watch:(_id,cursor,update,lost,native)=>watchWorkspaceLive({kind:'session',operation:'codex.sync',id,limit:100},cursor,update,lost,native),
});
const cache=new SessionCache({recent});
const entry=cache.activate('codex',id);
cache.watch(entry,result=>root.render(<SessionConversation application="codex" items={result.items}/>),()=>{document.title='lost';});
attachWorkspaceLive(socket,()=> 'fixture','body');
void cache.read(entry,new AbortController().signal);
let sent='';
new MutationObserver(()=>{
 const text=document.querySelector('.conversation-progress-live')?.textContent;
 if(text&&text!==sent){sent=text;socket.send(JSON.stringify({seen:text}));}
}).observe(document.body,{childList:true,characterData:true,subtree:true});
