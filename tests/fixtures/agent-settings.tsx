import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {AgentSessionSettings} from '../../src/client/AgentSessionSettings';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
import '../../src/client/uw.css';
setToken('synthetic-agent-settings-token');
function Fixture(){
 const [id,setId]=useState('thread-a');
 return <main className="uw-settings-pane" style={{maxWidth:430,margin:'20px auto'}}><h3>会话设置</h3><p>项目与会话名称保持同步。</p><button onClick={()=>setId(id==='thread-a'?'thread-b':'thread-a')}>切换测试会话</button><AgentSessionSettings key={id} threadId={id} active online archived={false}/></main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
