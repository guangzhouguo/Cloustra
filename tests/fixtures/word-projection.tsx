import {createRoot} from 'react-dom/client';
import {WordProjectionPage} from '../../src/client/WordProjectionPage';
import {clearAccess,cancelRemoteTransfers} from '../../src/client/api';
const computer='/computers/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';history.replaceState(null,'',computer+'/?wordProjection=1');
createRoot(document.getElementById('root')!).render(<><WordProjectionPage/><button onClick={()=>cancelRemoteTransfers()}>模拟连接重建</button><button onClick={()=>clearAccess()}>撤销测试连接</button></>);
