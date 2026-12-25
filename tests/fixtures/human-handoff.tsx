import React from 'react';
import {createRoot} from 'react-dom/client';
import {HumanBrowserConnection,HumanBrowserInbox} from '../../src/client/human-browser/HumanBrowserPanel';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
setToken('fixture-token');
function Fixture(){
 const [session,setSession]=React.useState('session-a');
 return <>
  <HumanBrowserConnection ready/>
  <button onClick={()=>setSession('session-a')}>Agent A</button>
  <button onClick={()=>setSession('session-b')}>Agent B</button>
  <button onClick={()=>setSession('')}>其他页面</button>
  <main><HumanBrowserInbox ready={!!session} sessionId={session}/></main>
 </>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
