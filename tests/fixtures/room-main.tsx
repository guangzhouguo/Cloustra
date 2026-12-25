import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {RoomMainSession} from '../../src/client/room-coordinator/RoomMainSession';
import {FixtureToolWindows} from './tool-window-provider';
import {setToken} from '../../src/client/api';
import type {AppWorkspaceSession} from '../../src/shared/agent-workspace';
import '../../src/client/styles.css';
const session:AppWorkspaceSession={id:'11111111-1111-4111-8111-111111111111',projectId:'22222222-2222-4222-8222-222222222222',title:'主会话',agent:'deepseek',nativeThreadId:null,cwd:'/fixture',collaboration:'execute_reply',archived:false,updatedAt:'now',summary:null};
setToken('fixture-room-token');
function Fixture(){const [show,setShow]=useState(true),[opened,setOpened]=useState(''),[other,setOther]=useState(false);const selected=other?{...session,id:'44444444-4444-4444-8444-444444444444',projectId:'55555555-5555-4555-8555-555555555555',title:'另一房间主会话'}:session;return <><button onClick={()=>setShow(v=>!v)}>切换视图</button><button onClick={()=>setOther(v=>!v)}>切换房间</button><output>{opened}</output><div style={{height:'calc(100dvh - 45px)'}}>{show&&<RoomMainSession key={selected.id} session={selected} active ready onMenu={()=>{}} onOpenSession={async id=>{setOpened(id);}}/>}</div></>;}
createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).has('roomUw')?<FixtureToolWindows><Fixture/></FixtureToolWindows>:<Fixture/>);
