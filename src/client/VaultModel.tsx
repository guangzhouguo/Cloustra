import {useEffect,useRef,useState} from 'react';
import type {ModelCatalog} from '../shared/model-service';
import type {ButlerSettings} from '../shared/types';
import {ACCOUNT_CHANGE} from './account-devices';
import {apiGet,getAccessMode,getAccessSignal} from './api';
import {AccountModelSetup} from './AccountModelSetup';
import {ModelServicePanel} from './ModelServiceSettings';
import {SetupDialog} from './SetupCenter';
import type {LeaveGuard,ModelPage} from './StatusModel';
import {uiText} from './language';
import {PersonalKeyringUnlock} from './web-passwords/PersonalKeyring';
import type {ModelSession} from './model-keyring';
import './host-capabilities.css';

type Props={settings?:ButlerSettings;close:()=>void;saved:()=>void};
export function VaultModel({settings,close,saved}:Props){
 const guard=useRef<LeaveGuard>(null);
 const dismiss=()=>guard.current?guard.current.leave(close):close();
 useEffect(()=>{
  const signal=getAccessSignal();
  const changed=(event:StorageEvent)=>{if(event.key===ACCOUNT_CHANGE||event.key===null)close()};
  window.addEventListener('storage',changed);
  window.addEventListener('pagehide',close);
  window.addEventListener('cloustra:keyring-lock',close);
  signal.addEventListener('abort',close);
  return()=>{
   window.removeEventListener('storage',changed);
   window.removeEventListener('pagehide',close);
   window.removeEventListener('cloustra:keyring-lock',close);
   signal.removeEventListener('abort',close);
  };
 },[close]);
 return <SetupDialog title={uiText('云舱模型')} className="vault-model-dialog" onClose={dismiss}>
  {settings?.modelService?.custody==='managed'?<p>{uiText('由主机或群组提供模型服务。')}</p>:
   <PersonalKeyringUnlock>{(owner,vault)=>
    <Editor settings={settings} close={close} saved={saved} guard={guard} session={{owner,vault}}/>
   }</PersonalKeyringUnlock>}
 </SetupDialog>;
}

// This component (including the draft and catalog) unmounts on every lock.
function Editor({settings,close,saved,guard,session}:Props&{guard:React.RefObject<LeaveGuard|null>;session:ModelSession}){
 const [page,setPage]=useState<ModelPage>(settings?.credentialConfigured?'summary':'editor');
 const [catalog,setCatalog]=useState<ModelCatalog>();
 const [remote,setRemote]=useState(false);
 const capability=settings?.modelService;
 // Never resolve the isolated overlay to the viewer's loopback model service.
 const local=!window.cloustraKeyringOverlay&&getAccessMode()==='local';
 const savedOnAccount=()=>{
  if(local)void apiGet('/api/model-service',getAccessSignal()).catch(()=>{}).then(saved);
  else saved();
 };
 const manage=(data:ModelCatalog)=>{
  setCatalog(data);
  setPage(data.connections.find(c=>c.id===data.activeId)?.configured?'summary':'editor');
 };
 const own=local&&capability?.custody!=='account';
 const firstUse=own&&!catalog&&!settings?.credentialConfigured&&
  !capability?.configurationError&&capability?.credentialSource!=='unavailable';
 const setup=<AccountModelSetup openRemote={data=>{setRemote(true);manage(data)}} session={session} guard={guard} onDone={close} onSaved={savedOnAccount} manage={firstUse?manage:undefined}/>;
 return <div className="feature-status">
  {!catalog&&(firstUse||!own)?setup:<>
   {page==='manage'&&<button type="button" className="feature-link" onClick={()=>guard.current?guard.current.leave(()=>setPage('summary')):setPage('summary')}>{uiText('返回云舱模型')}</button>}
   <ModelServicePanel key={remote?'account':'keeper'} remote={remote} modelSession={session} initialCatalog={catalog} status={{page,setPage,guard,choices:capability?.models??[]}} accountSetup={setup} onSaved={remote?savedOnAccount:saved}/>
  </>}
 </div>;
}
