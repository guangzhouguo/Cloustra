import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {useSessionAttention} from '../../src/client/use-session-attention';
import {useVisibleReply} from '../../src/client/use-visible-reply';
import {sessionItemKey} from '../../src/shared/session-sync';
import {SessionStatus} from '../../src/client/SessionStatus';
import {workspaceSessionIndicator,workspaceSessionSummary} from '../../src/client/workspace-session-summary';
import {setToken} from '../../src/client/api';
import {setAppSurfaceActive} from '../../src/client/app-surface-visibility';
import type {SessionSummary} from '../../src/shared/types';
setToken('fixture');
function Fixture({leave}:{leave:()=>void}){
 const attention=useSessionAttention(),[phase,setPhase]=useState<'inProgress'|'completed'>('inProgress'),[ordinal,setOrdinal]=useState(1),[,redraw]=useState(0);
 const requested=new URLSearchParams(location.search).get('agent');
 const provider=requested==='zcode'||requested==='antigravity'?requested:'codex';
 const native={id:provider==='codex'?'native-thread':'app-session',provider,title:'测试任务',latestTurn:{id:`turn-${ordinal}`,ordinal,status:phase}} as SessionSummary;
 const record={id:'app-session',nativeThreadId:provider==='codex'?native.id:null,agent:provider,summary:native,nativeRunState:'active'} as const;
 const workspace=location.search.includes('workspace');
 const thread=workspace?workspaceSessionSummary(record as any):native;
 const [viewport,setViewport]=useState<HTMLDivElement|null>(null);
 const showReply=location.search.includes('liveReply');
 const answer={id:'reply-'+ordinal,turnId:native.latestTurn!.id,role:'assistant' as const,kind:'text',text:'最终回复',timestamp:null};
 useVisibleReply({session:native,coverage:'visible',latestTurn:native.latestTurn,items:[answer]},viewport,showReply);
 const indicator=workspace?workspaceSessionIndicator(record as any,attention):attention.indicator(thread);
 useEffect(()=>{attention.observe([thread],new Date().toISOString());redraw(n=>n+1);},[phase,ordinal,attention]);
 return <>{showReply&&<div ref={setViewport} style={{height:100,overflow:'auto'}}>
  <div data-session-item-key={sessionItemKey(answer)}>最终回复</div>
 </div>}<span role="status">{indicator??'read'}</span><SessionStatus state={indicator}/><button onClick={()=>setPhase('completed')}>完成</button><button onClick={()=>{attention.markViewed({session:native,latestTurn:native.latestTurn,coverage:'complete'} as any,true);redraw(n=>n+1);}}>阅读</button><button onClick={()=>{attention.markViewed({session:native,latestTurn:native.latestTurn,coverage:'complete'} as any,true);setAppSurfaceActive(false);}}>阅读后离开</button><button onClick={leave}>切换到其他视图</button><button onClick={()=>setAppSurfaceActive(false)}>后台</button><button onClick={()=>setAppSurfaceActive(true)}>返回</button><button onClick={()=>{setOrdinal(n=>n+1);setPhase('inProgress');}}>下一轮</button></>;
}
function App(){const [shown,setShown]=useState(true);return shown?<Fixture leave={()=>setShown(false)}/>:<p>其他视图</p>;}
createRoot(document.getElementById('root')!).render(<App/>);
