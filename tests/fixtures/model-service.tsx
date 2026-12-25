import {useState} from 'react';
import {PersonalKeyringUnlock} from '../../src/client/web-passwords/PersonalKeyring';
import {uiText} from '../../src/client/language';
import {createRoot} from 'react-dom/client';
import {CredentialVault} from '../../src/client/CredentialVault';
import {applyViewLanguage} from '../../src/client/language';
import {ModelServiceSettings,ModelServicePanel} from '../../src/client/ModelServiceSettings';
import {FeatureStatusProvider,HostCapabilitiesButton} from '../../src/client/HostCapabilities';
import {setAccessMode,setToken} from '../../src/client/api';
import {DEFAULT_MODEL_BASE_URL} from '../../src/shared/model-service';
import type {ButlerSettings} from '../../src/shared/types';
import '../../src/client/styles.css';

setAccessMode('local');
setToken('fixture-token');
const settings:ButlerSettings={
 model:'deepseek-v4-flash',baseUrl:DEFAULT_MODEL_BASE_URL,credentialConfigured:true,runtime:'fixture',
 modelService:{version:1,custody:'brain',canConfigure:true,connectionManager:true,models:[]},
};
const params=new URLSearchParams(location.search);
const search=params.get('search');
const feature=params.get('feature');
if(feature)settings.modelService={
 version:1,custody:feature==='managed'?'managed':'brain',canConfigure:feature!=='managed',connectionManager:true,
 models:[{id:'deepseek-flash',label:'DeepSeek Flash'},{id:'deepseek-v4-pro',label:'DeepSeek V4 Pro'}],
};
if(feature==='empty'||feature==='required'){
 settings.credentialConfigured=false;settings.model='';
 if(feature==='required')settings.modelService={version:1,custody:'required',canConfigure:false,models:[]};
}
if(params.has('en'))await applyViewLanguage('en');
function ModelFixture(){
 const [open,setOpen]=useState(false);
 const configure=feature==='managed'?undefined:()=>setOpen(true);
 return <FeatureStatusProvider configureModel={configure}>
  <HostCapabilitiesButton/>
  {configure&&<button onClick={configure}>{uiText('云舱模型')}</button>}
  {open&&<CredentialVault settings={settings} modelOnly onClose={()=>setOpen(false)}/>}
 </FeatureStatusProvider>;
}
createRoot(document.getElementById('root')!).render(feature?<ModelFixture/>:<main className="page-content">
 <div className="content-card">
  {params.has('settings')?<ModelServiceSettings settings={settings}/>:<PersonalKeyringUnlock>{(owner,vault)=>
   <ModelServicePanel modelSession={{owner,vault}} search={search??''}/>
  }</PersonalKeyringUnlock>}
 </div>
</main>);
