import {createRoot} from 'react-dom/client';
import {NotificationSettings} from '../../src/client/NotificationSettings';
import {setAccessMode,setToken} from '../../src/client/api';
import '../../src/client/styles.css';
setAccessMode('local');setToken('notification-fixture-local-token');
createRoot(document.getElementById('root')!).render(<main style={{maxWidth:650,margin:'20px auto'}}><NotificationSettings/></main>);
