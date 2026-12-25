import {SessionInteractionsButton} from '../../src/client/SessionInteractionsButton';
import {FixtureToolWindows} from './tool-window-provider';
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {FloatingUw,UwConversation} from '../../src/client/UwWorkspace';
import {offlineSession} from '../../src/client/cloud-session';
import {setAccessMode,setToken} from '../../src/client/api';
import {useMobileViewport} from '../../src/client/mobile';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
import '../../src/client/compact-composer.css';
setToken('synthetic-test-token');
const publicQuestion=new URLSearchParams(location.search).has('public-question');
if(publicQuestion)setAccessMode('public');
const detail=offlineSession({id:publicQuestion?'11111111-1111-4111-8111-111111111111':'thread-test',title:'互动测试'});
if(new URLSearchParams(location.search).has('artifact')){
 setAccessMode('public');
 const preceding=new URLSearchParams(location.search).has('distant')?Array.from({length:75},(_,n)=>({id:'text-'+n,role:'user' as const,kind:'userMessage',timestamp:null,text:'普通文字消息 '+n})):[];
 detail.items=[...preceding,{id:'output',role:'assistant',kind:'agentMessage',timestamp:null,text:'[报告](/tmp/report.pdf)'}];
}
function Fixture(){
 useMobileViewport();
 const [queueTarget,setQueueTarget]=useState<HTMLDivElement|null>(null);
 const [loaded,setLoaded]=useState(!location.search.includes('slow-detail'));
 const release=!loaded&&<button onClick={()=>setLoaded(true)}>完成会话历史加载</button>;
 const interactions=<SessionInteractionsButton threadId={detail.session.id}/>;
 const inline=new URLSearchParams(location.search).has('inline');
 return <FixtureToolWindows>{inline?<div className="workspace-shell" style={{gridTemplateColumns:'minmax(0,1fr)'}}><div className="app application-workspace" style={{gridTemplateColumns:'minmax(0,1fr)'}}><main className="main">
  <header className="topbar">{interactions}</header>
  <div className="main-body"><div className="page-content application-content">{release}{loaded&&<UwConversation detail={detail} active/>}</div></div>
  <div ref={setQueueTarget} className="codex-inline-queue-host"/>
  <section className="codex-composer-wrap"><div className="compact-composer"><div className="compact-composer-row"><textarea aria-label="主会话消息" placeholder="发送消息…"/><button className="compact-send">发送</button></div></div></section>
 </main></div></div>:<main>{interactions}{release}{loaded&&<UwConversation detail={detail} active/>}</main>}<FloatingUw selectedThreadId={detail.session.id} detail={loaded?detail:null} queueTarget={queueTarget} active ready onSelectSession={()=>{}}/></FixtureToolWindows>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
