import {createRoot} from 'react-dom/client';
import {DirectConnection,useDirectConnection} from '../../src/client/DirectConnection';
import {MobileAccessGate} from '../../src/client/MobileAccess';
import {CloudSessionProvider,useCloudSession} from '../../src/client/CloudSession';
import {useService} from '../../src/client/hooks';
import {apiGet,apiPost,apiFile,clearAccess,getDirectController} from '../../src/client/api';
function Harness(){const service=useService(),cloud=useCloudSession(),direct=useDirectConnection();
 (window as any).directFixture={apiGet,apiPost,apiFile,clearAccess,getDirectController,refresh:service.refresh};
 return <><DirectConnection/><textarea aria-label="Synthetic draft" defaultValue="保留草稿"/><p id="direct-state">{direct.state}</p><p id="cloud-state">{cloud.offline?'offline':'online'}</p><p id="service-error">{service.error}</p><p id="service-data">{JSON.stringify({messages:service.data?.messages??[],tasks:service.data?.tasks??[]})}</p></>;
}
createRoot(document.getElementById('root')!).render(<MobileAccessGate><CloudSessionProvider><Harness/></CloudSessionProvider></MobileAccessGate>);
