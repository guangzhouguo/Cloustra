import {FixtureToolWindows} from './tool-window-provider';
import {createRoot} from 'react-dom/client';
import {UwDocumentHost} from '../../src/client/UwDocumentEditor';
import {openUwDocument} from '../../src/client/uw-document-client';
import {useMobileViewport} from '../../src/client/mobile';
import {setToken,clearAccess} from '../../src/client/api';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
import '../../src/client/tablet.css';
const thread='11111111-1111-4111-8111-111111111111',id=new URLSearchParams(location.search).get('document')??'22222222-2222-4222-8222-222222222222';
setToken('document-toolbar-fixture');
window.addEventListener('fixture-revoke-access',()=>clearAccess());
function Fixture(){useMobileViewport();return <><label>背景搜索<input/></label><button type="button" onClick={()=>openUwDocument(thread,{documentId:id})}>打开文档</button><UwDocumentHost threadId={thread} sessionTitle="文档工具栏验证"/></>;}
createRoot(document.getElementById('root')!).render(<FixtureToolWindows><Fixture/></FixtureToolWindows>);
