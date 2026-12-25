import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {TownWorkspace} from '../../src/client/town/TownWorkspace';
import {setToken,setAccessMode} from '../../src/client/api';
import {dispatchSyncEvent} from '../../src/client/sync-events';
import '../../src/client/styles.css';
setToken('town-fixture');
if(new URLSearchParams(location.search).has('remote'))setAccessMode('public');
function Fixture(){const [ready,setReady]=useState(true),[active,setActive]=useState(true),[opened,setOpened]=useState('');return <><button onClick={()=>setActive(!active)}>测试切换</button><button onClick={()=>dispatchSyncEvent({type:'session.changed',app:'codex'})}>测试更新</button><output>{opened}</output><button onClick={()=>setReady(!ready)}>测试连接</button><TownWorkspace collaborationEmbedded={new URLSearchParams(location.search).get('collaborationFrame')==='1'} active={active} ready={ready} onSession={s=>setOpened(s.id)} onProjects={()=>setOpened('projects')}/></>;}
createRoot(document.getElementById('root')!).render(<Fixture/>);
