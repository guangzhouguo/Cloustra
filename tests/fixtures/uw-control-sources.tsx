import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {CodexInteractions} from '../../src/client/CodexInteractions';
import {setToken} from '../../src/client/api';
setToken('synthetic-test-token');
function Fixture(){
 const [threadId,setThreadId]=useState('thread-test');
 return <><button onClick={()=>setThreadId('thread-next')}>切换测试会话</button><CodexInteractions threadId={threadId} active ready includeQueue={false}/></>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
