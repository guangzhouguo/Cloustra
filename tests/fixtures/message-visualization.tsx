import {createRoot} from 'react-dom/client';
import {MessageContent} from '../../src/client/message-content';
import {UwDocumentScope} from '../../src/client/uw-document-client';
import {setToken} from '../../src/client/api';
setToken('visualization-test');
const params=new URLSearchParams(location.search),computer=params.get('computer');
if(computer){history.replaceState(null,'',computer+'/');const meta=document.createElement('meta');meta.name='butler-client-base';meta.content=computer+'/_client/test-build';document.head.append(meta);}
const content=<UwDocumentScope value="11111111-1111-4111-8111-111111111111"><MessageContent text={'草图说明。\n\n\uE200visualize\uE202{"path":"/Users/example/design.html","mode":"wide"}\uE201\n\n后续说明。'}/></UwDocumentScope>;
createRoot(document.getElementById('root')!).render(params.has('shell')?<>
 <header style={{position:'fixed',inset:'0 0 auto',height:120,zIndex:30,background:'#eef2eb'}}>会话标题和连接状态</header>
 <main style={{position:'fixed',inset:'120px 0 84px',overflow:'auto',zIndex:0}}><div style={{height:300}}/><div style={{transform:'translateZ(0)',padding:12}}>{content}</div><div style={{height:600}}/></main>
 <footer style={{position:'fixed',inset:'auto 0 0',height:84,zIndex:30,background:'#eef2eb'}}>消息输入栏</footer>
</>:<main style={{maxWidth:720,margin:'20px auto',padding:16}}>{content}</main>);
