import {SessionInteractionsButton} from '../../src/client/SessionInteractionsButton';
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {FixtureToolWindows} from './tool-window-provider';
import {useToolWindows} from '../../src/client/ToolWindows';
import {FloatingUw} from '../../src/client/UwWorkspace';
import {offlineSession} from '../../src/client/cloud-session';
import {openMagicSpace} from '../../src/client/magic-space-client';
import {ToolWindowShell} from '../../src/client/ToolWindowShell';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
setToken('uw-window-fixture');
const oldTab=new URLSearchParams(location.search).get('legacy');
function Fixture(){
 const tools=useToolWindows();
 const [id,setId]=useState(a),[active,setActive]=useState(true);
 const detail=offlineSession({id,title:id===a?'会话 A':'会话 B'});
 const owner={computerBase:'',threadId:id,sessionTitle:detail.session.title};
 return <>
  <nav style={{position:'absolute',left:0,top:0,width:'100%',display:'flex',flexWrap:'wrap'}}>
   <input aria-label="背景搜索"/>
   <button onClick={()=>setId(id===a?b:a)}>切换会话</button>
   <button onClick={()=>setActive(!active)}>切换应用</button>
   <button onClick={()=>tools.open({kind:'session-settings',owner})}>会话设置</button>
   <button onClick={()=>openMagicSpace(id)}>打开文件空间</button>
   <SessionInteractionsButton threadId={id}/>
   {(oldTab==='chat'||oldTab==='gpt')&&<button onClick={()=>tools.open({kind:'uw',owner,tab:oldTab})}>旧版请求</button>}
  </nav>
  <output aria-label="所选会话">{id===a?'A':'B'}</output>
  <div hidden={!active}><FloatingUw detail={detail} selectedThreadId={id} active={active} ready onSelectSession={()=>{}}/></div>
 </>;
}
createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).has('butlerToolWindow')?<ToolWindowShell/>:<FixtureToolWindows><Fixture/></FixtureToolWindows>);
