import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {SessionConversation} from '../../src/client/SessionConversation';
import {CodexInteractions} from '../../src/client/CodexInteractions';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
import '../../src/client/compact-composer.css';
import '../../src/client/uw.css';
import '../../src/client/chen-appearance.css';
import '../../src/client/interface-theme.css';

setToken('synthetic-inline-token');
const replies=[
 {questionItemId:'a',question:'要保存到哪里？',answer:'项目文件夹'},
 {questionItemId:'b',question:'要导出哪些格式？',answer:'PDF 和 Markdown，保留原始排版'},
 {questionItemId:'c',question:'完成后如何提醒？',answer:'只在应用内通知'},
];
const sourceText='<send_user_message_question_reply>'+JSON.stringify(replies)+'</send_user_message_question_reply>';
function Fixture(){
 const [target,setTarget]=useState<HTMLDivElement|null>(null);
 return <div className="workspace-shell" style={{gridTemplateColumns:'minmax(0,1fr)'}}><div className="app application-workspace" style={{gridTemplateColumns:'minmax(0,1fr)'}}><main className="main">
  <header className="topbar">会话交互</header>
  <div className="main-body"><div className="page-content application-content"><SessionConversation application="codex" items={[{id:'reply',turnId:'earlier',role:'user',kind:'userMessage',timestamp:null,text:'已提交',sourceText}]}/><p className="history-bottom">本次读取 · 部分历史</p></div></div>
  <div ref={setTarget} className="codex-inline-queue-host"/>
  <section className="codex-composer-wrap"><div className="compact-composer"><div className="compact-composer-row"><textarea aria-label="主会话消息" placeholder="发送消息…"/><button className="compact-send">发送</button></div></div></section>
  {target&&<CodexInteractions threadId="inline-test" active ready controlsTarget={target} queueTarget={target}/>}
 </main></div></div>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
