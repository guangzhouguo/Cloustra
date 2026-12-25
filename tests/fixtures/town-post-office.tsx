import {StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {TownWorkspace} from '../../src/client/town/TownWorkspace';
import {MailWorkspace} from '../../src/client/mail/MailWorkspace';
import {useInterfaceLanguage,changeInterfaceLanguage} from '../../src/client/language';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
Object.assign(window,{changeInterfaceLanguage});
setToken('postal-synthetic-only');
function Fixture(){useInterfaceLanguage();const [account,setAccount]=useState('11111111-1111-4111-8111-111111111111');return location.search.includes('controlled')?<><button onClick={()=>setAccount('22222222-2222-4222-8222-222222222222')}>测试换到 Bob</button><MailWorkspace ready selectedAccountId={account} onAccountChange={setAccount} onClose={()=>{}}/></>:<TownWorkspace active ready onSession={()=>{}} onProjects={()=>{}}/>;}
createRoot(document.getElementById('root')!).render(<StrictMode><Fixture/></StrictMode>);
