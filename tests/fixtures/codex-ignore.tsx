import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {CodexInteractions,type CodexControlStatus} from '../../src/client/CodexInteractions';
import {setToken} from '../../src/client/api';
setToken('synthetic-test-token');
function Fixture(){
  const [threadId,setThreadId]=useState('thread-a'),[status,setStatus]=useState<CodexControlStatus>();
  return <><button onClick={()=>setThreadId('thread-a')}>Session A</button><button onClick={()=>setThreadId('thread-b')}>Session B</button><p data-testid="count">{status?.threadId===threadId?status.total:'connecting'}</p><CodexInteractions threadId={threadId} active ready onStatusChange={setStatus}/></>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
