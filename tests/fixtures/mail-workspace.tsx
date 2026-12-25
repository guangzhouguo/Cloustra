import React,{lazy,Suspense,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {useMobileViewport} from '../../src/client/mobile';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
const Mail=lazy(()=>import('../../src/client/mail/MailWorkspace').then(m=>({default:m.MailWorkspace})));
setToken('synthetic-token');
function Fixture(){useMobileViewport();const [open,setOpen]=useState(!location.search.includes('lazy'));return open?<Suspense fallback={<p>正在加载邮箱</p>}><Mail ready onClose={()=>{}}/></Suspense>:<button onClick={()=>setOpen(true)}>打开邮箱</button>;}
createRoot(document.getElementById('root')!).render(<React.StrictMode><Fixture/></React.StrictMode>);
