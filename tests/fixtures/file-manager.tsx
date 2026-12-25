import {FixtureToolWindows} from './tool-window-provider';
import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {MagicSpace} from '../../src/client/MagicSpace';
import {UwDocumentHost} from '../../src/client/UwDocumentEditor';
import {setToken} from '../../src/client/api';
import {dispatchSyncEvent} from '../../src/client/sync-events';
import {openMagicSpace} from '../../src/client/magic-space-client';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
const thread=new URLSearchParams(location.search).get('session')??'11111111-1111-4111-8111-111111111111';setToken('file-manager-fixture');
window.addEventListener('fixture-documents-changed',()=>dispatchSyncEvent({type:'documents.changed'}));
function Fixture(){const [open,setOpen]=useState(true),windowed=new URLSearchParams(location.search).has('windowed');return <><button onClick={()=>windowed?openMagicSpace(thread):setOpen(true)}>打开 M 空间</button>{!windowed&&<MagicSpace threadId={thread} sessionTitle="分类验证" active ready open={open} onOpenChange={setOpen} onSelectSession={()=>{}}/>}<UwDocumentHost threadId={thread} sessionTitle="分类验证"/></>;}
createRoot(document.getElementById('root')!).render(<FixtureToolWindows>{<Fixture/>}</FixtureToolWindows>);
