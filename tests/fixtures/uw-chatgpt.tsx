import {FixtureToolWindows} from './tool-window-provider';
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {FloatingUw} from '../../src/client/UwWorkspace';
import {offlineSession} from '../../src/client/cloud-session';
import type {AppWorkspaceSession} from '../../src/shared/agent-workspace';
import {UwChatGpt} from '../../src/client/UwChatGpt';
import {setToken} from '../../src/client/api';
import {ButlerWorkspace} from '../../src/client/ButlerWorkspace';
import {ApplicationSwitchContext} from '../../src/client/MobileApplicationSwitcher';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
import '../../src/client/mobile-navigation.css';
import '../../src/client/tablet.css';
setToken('test-token');
function Fixture(){const [id,setId]=useState('11111111-1111-4111-8111-111111111111');return <main style={{height:'100dvh',display:'flex',flexDirection:'column',width:'100%'}}><nav><button onClick={()=>setId('11111111-1111-4111-8111-111111111111')}>会话 A</button><button onClick={()=>setId('22222222-2222-4222-8222-222222222222')}>会话 B</button></nav><UwChatGpt sessionId={id} active ready/></main>;}
function IntegratedFixture(){
 const [selected,setSelected]=useState('a'),[bound,setBound]=useState(false);
 const id=selected==='a'?'11111111-1111-4111-8111-111111111111':'22222222-2222-4222-8222-222222222222';
 const isBound=selected==='a'||bound;
 const appSession:AppWorkspaceSession={id,projectId:'project',title:selected,cwd:'',nativeThreadId:isBound?id:null,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'',summary:null};
 const detail=isBound?offlineSession({id,title:selected}):null;
 return <><nav><button onClick={()=>setSelected('a')}>会话 A</button><button onClick={()=>setSelected('b')}>会话 B</button><button onClick={()=>setBound(true)}>绑定 B</button></nav><FloatingUw detail={detail} appSession={appSession} active ready onSelectSession={()=>{}}/></>;
}
function NavigationFixture(){
 const [selected,choose]=useState<any>(location.search.includes('browserlayout')?'butler':'codex');
 const service:any={data:{settings:{model:'deepseek-v4-flash',credentialConfigured:false},system:{hostname:'Fixture Mac',platform:'darwin',architecture:'arm64',uptimeSeconds:10,cpuCount:8,loadAverage:[0],totalMemory:1024,freeMemory:512,observedAt:''},adapters:[],messages:[],tasks:[]},setData:()=>{},error:'',loading:false,connected:true,online:true,refresh:async()=>{},loadOlderMessages:async()=>{},loadingMessages:false};
 return <ApplicationSwitchContext.Provider value={{applications:[],selected,choose}}><div className="workspace-host" hidden={selected!=='codex'}><UwChatGpt sessionId="11111111-1111-4111-8111-111111111111" active={selected==='codex'} ready/></div><div className="workspace-host" hidden={selected!=='butler'}><ButlerWorkspace service={service} initialView={location.search.includes('browserlayout')?'browser':undefined} selectedApplication={selected} importedContext={null} onOpenApplication={choose}/></div><output hidden={location.search.includes('browserlayout')} aria-label="当前应用">{selected}</output></ApplicationSwitchContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<FixtureToolWindows>{location.search.includes('browserlayout')?<div className="workspace-shell"><nav className="application-rail" aria-label="应用切换"/><div className="workspace-body"><NavigationFixture/></div></div>:location.search.includes('navigation')?<NavigationFixture/>:location.search.includes('integrated')?<IntegratedFixture/>:<Fixture/>}</FixtureToolWindows>);
