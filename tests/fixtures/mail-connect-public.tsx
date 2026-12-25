import React from 'react';
import {createRoot} from 'react-dom/client';
import {MailConnect} from '../../src/client/mail/MailConnect';
import {setAccessMode,setToken} from '../../src/client/api';
import type {MailCapabilities} from '../../src/shared/mail';
const setup=new URLSearchParams(location.search).has('setup');
setAccessMode(setup?'local':'public');setToken('synthetic');
const server={host:'mail.example.test',port:993,security:'tls' as const};
const capabilities:MailCapabilities={canSetupGoogle:setup,available:true,canConfigure:true,providers:[
 {id:'gmail',name:'Gmail',help:'Google 登录',imap:server,smtp:server,webmail:'https://mail.google.com/'},
 {id:'qq',name:'QQ 邮箱',help:'授权码',imap:server,smtp:server,webmail:'https://mail.qq.com/'},
 {id:'outlook',name:'Outlook',help:'Microsoft 登录',imap:server,smtp:server,webmail:'https://outlook.live.com/'},
],oauth:{google:new URLSearchParams(location.search).get('oauth')==='true',microsoft:false},note:''};
createRoot(document.getElementById('root')!).render(<MailConnect capabilities={capabilities} onClose={()=>{}} onConnected={()=>{document.getElementById('root')!.textContent='已连接';}}/>);
