import {StrictMode,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {useComposerAutosize} from '../../src/client/useComposerAutosize';
import {useMobileViewport} from '../../src/client/mobile';
import {CodexVoiceChat} from '../../src/client/CodexVoiceChat';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
import '../../src/client/compact-composer.css';
if(location.search==='?voice')setToken('fixture-token');
function Fixture(){
 useMobileViewport();const input=useRef<HTMLTextAreaElement>(null),[text,setText]=useState('');useComposerAutosize(input,text);
 if(location.search==='?voice')return <main><textarea ref={input} aria-label="消息草稿" value={text} onChange={e=>setText(e.target.value)}/><CodexVoiceChat threadId="11111111-1111-4111-8111-111111111111" title="测试会话" disabled={false}/></main>;
 return <div className="workspace-shell" style={{display:'flex',flexDirection:'column'}}><main style={{flex:1,minHeight:0,overflow:'auto'}}>聊天内容</main><section className="codex-composer-wrap"><div className="compact-composer"><div className="compact-composer-row has-content"><textarea ref={input} aria-label="消息草稿" value={text} onChange={event=>setText(event.target.value)}/><button type="button" className="composer-more">更多</button><button type="button" className="compact-send">发送</button></div></div></section></div>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><Fixture/></StrictMode>);
