import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {setAccessMode,setToken} from '../../src/client/api';
import {CredentialControlPanel} from '../../src/client/CredentialControlPanel';
import {credentialRequest} from '../../src/client/credential-vault-api';
import type {CredentialCatalog} from '../../src/shared/credential-vault';
import '../../src/client/styles.css';
import '../../src/client/credential-vault.css';

// Simulate the previous client to verify existing signed devices can still
// revoke access after upgrading. This page is not a product entry point.
function LegacyClient(){
 const [catalog,setCatalog]=useState<CredentialCatalog>();
 const refresh=async()=>setCatalog(await credentialRequest<CredentialCatalog>('list'));
 return <div className="credential-vault">
  <button type="button" onClick={()=>void refresh()}>加载旧主机凭据</button>
  <CredentialControlPanel records={catalog?.records??[]} personalIds={catalog?.personalIds} onChanged={async()=>{if(catalog)await refresh();}}/>
 </div>;
}
setAccessMode(location.search.includes('local')?'local':'public');
setToken('fixture-token');
createRoot(document.getElementById('root')!).render(<LegacyClient/>);
