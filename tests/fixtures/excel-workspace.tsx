import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {FixtureToolWindows} from './tool-window-provider';
import {HostReadinessProvider} from '../../src/client/host-readiness';
import {ApplicationCenter} from '../../src/client/application-center/ApplicationCenter';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
setToken('synthetic-excel-test');
const noop=()=>{};
function Fixture(){
 const [managing,onManage]=useState(false);
 return <FixtureToolWindows><HostReadinessProvider><section className="workspace-shell" style={{display:'block'}}><ApplicationCenter managing={managing} onManage={onManage} ready onHome={noop} onPaint={noop} onBrowser={noop} onSetup={noop}/></section></HostReadinessProvider></FixtureToolWindows>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
