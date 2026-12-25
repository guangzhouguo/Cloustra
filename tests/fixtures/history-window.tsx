import {createRoot} from 'react-dom/client';
import {FixtureToolWindows} from './tool-window-provider';
import {UwDocumentHost} from '../../src/client/UwDocumentEditor';
import {openUwDocument} from '../../src/client/uw-document-client';
import {openMagicSpace} from '../../src/client/magic-space-client';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
const thread='11111111-1111-4111-8111-111111111111',id=new URLSearchParams(location.search).get('document')!;setToken('history-window-fixture');
createRoot(document.getElementById('root')!).render(<FixtureToolWindows><label>背景搜索<input/></label><button onClick={()=>openUwDocument(thread,{documentId:id})}>打开批注</button><button onClick={()=>openMagicSpace(thread)}>打开空间</button><UwDocumentHost threadId={thread} sessionTitle="历史窗口"/></FixtureToolWindows>);
