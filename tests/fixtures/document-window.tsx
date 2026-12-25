import {addToMagicSpace} from '../../src/client/magic-space-client';
import {ToolWindowShell} from '../../src/client/ToolWindowShell';
import {FixtureToolWindows} from './tool-window-provider';
import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {UwDocumentHost} from '../../src/client/UwDocumentEditor';
import {openUwDocument} from '../../src/client/uw-document-client';
import {setToken} from '../../src/client/api';
import {useMobileViewport} from '../../src/client/mobile';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
import '../../src/client/tablet.css';
const threadA='11111111-1111-4111-8111-111111111111',threadB='33333333-3333-4333-8333-333333333333';
setToken('window-document-fixture');
function Fixture(){
 useMobileViewport();const [selected,setSelected]=useState(threadA),[active,setActive]=useState(true);
 const id=new URLSearchParams(location.search).get('document')!;
 return <><label>背景搜索<input/></label><button onClick={()=>setSelected(value=>value===threadA?threadB:threadA)}>切换会话</button><button onClick={()=>setActive(value=>!value)}>切换应用</button><button onClick={()=>openUwDocument(threadA,{documentId:id})}>打开原文件</button><button onClick={()=>addToMagicSpace(threadA,{documentId:id},{open:true})}>将原文件加入空间</button><output aria-label="所选会话">{selected===threadA?'A':'B'}</output>{active&&<UwDocumentHost threadId={selected} sessionTitle={selected===threadA?'会话 A':'会话 B'}/>}</>;
}
createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).has('butlerToolWindow')?<ToolWindowShell/>:<FixtureToolWindows>{<Fixture/>}</FixtureToolWindows>);
