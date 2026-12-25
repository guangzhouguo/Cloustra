import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {RemoteDownload} from '../../src/client/RemoteDownload';
import {setToken,cancelRemoteTransfers} from '../../src/client/api';
import {FixtureToolWindows} from './tool-window-provider';
import {DesktopTransferProgress} from '../../src/client/DesktopTransferProgress';
setToken('download-test');
function Fixture(){const [visible,setVisible]=useState(true);return <><button onClick={()=>setVisible(true)}>打开预览</button><button onClick={()=>cancelRemoteTransfers()}>撤销连接</button>{visible&&<section aria-label="预览窗口"><RemoteDownload path="/api/attachments/11111111-1111-4111-8111-111111111111">下载原文件</RemoteDownload><button onClick={()=>setVisible(false)}>关闭预览</button></section>}</>;}
createRoot(document.getElementById('root')!).render(<FixtureToolWindows><DesktopTransferProgress/><Fixture/></FixtureToolWindows>);
