import {createRoot} from 'react-dom/client';
import {TownCreateDialog} from '../../src/client/town/TownCreateDialog';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
setToken('fixture');
createRoot(document.getElementById('root')!).render(<TownCreateDialog target={{kind:'session',project:{id:'11111111-1111-4111-8111-111111111111',name:'协作房间',roots:['/fixture'],nativeProjectId:null,collaboration:true}}} active ready nativeMini={!location.search.includes('legacy')} onClose={()=>{}} onRoom={()=>{}} onSession={()=>{}} onRefresh={()=>{}}/>);
