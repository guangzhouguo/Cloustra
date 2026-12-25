import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {AppWorkspaceSidebar} from '../../src/client/AppWorkspaceSidebar';
import {useAppWorkspace} from '../../src/client/useAppWorkspace';
import {setToken,setAccessMode,getDirectController} from '../../src/client/api';
import '../../src/client/styles.css';
import '../../src/client/codex-sidebar.css';
setToken('synthetic-order-token');
const mode=new URLSearchParams(location.search).get('mode');
if(mode==='cloud'||mode==='direct')setAccessMode('public');
if(mode==='direct'){
 const controller=getDirectController();controller.snapshot={...controller.snapshot,preference:'direct',state:'ready',version:'direct-business-v2'};
 controller.captureBusiness=()=>({peer:{requestRemote:async(call:unknown)=>(await fetch('/fixture-direct',{method:'POST',body:JSON.stringify(call)})).json()} as any,signal:new AbortController().signal,release(){}});
}
function Fixture(){
 const [search,setSearch]=useState(''),[online,setOnline]=useState(true),workspace=useAppWorkspace(true,true,online,null);
 return <div className="application-workspace"><aside className="sidebar" style={{position:'relative',width:'min(360px,100vw)',height:'90vh',transform:'none',display:'flex'}}>
  <input aria-label="筛选项目" value={search} onChange={e=>setSearch(e.target.value)}/><button onClick={()=>setOnline(v=>!v)}>{online?'断开连接':'重新连接'}</button>
  <AppWorkspaceSidebar directory={workspace.directory} search={search} archived="false" selected={workspace.selected} onSelect={workspace.select} loading={workspace.loading} error={workspace.error} viewedSession={null} online={online} onChanged={workspace.refresh} onCreated={()=>{}} selectionVersion={workspace.selectionVersion}/>
 </aside><output aria-label="当前会话">{workspace.selected?.title??'未选择'}</output></div>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
