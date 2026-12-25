import {uiText} from './language';
import {useState} from 'react';
import {installPaint,paintPackageInfo,uninstallPaint,usePaintInstallation} from './paint-package';

export function PaintPackageControls(){
 const status=usePaintInstallation(),[busy,setBusy]=useState(false),[received,setReceived]=useState(0),[error,setError]=useState('');
 const installed=status==='installed';
 async function change(){
  setBusy(true);setError('');setReceived(0);
  try{
   if(installed)await uninstallPaint();
   else await installPaint(setReceived);
  }catch(e){setError(e instanceof Error?e.message:'PS 插件操作失败，请重试。');}
  finally{setBusy(false);}
 }
 return <section aria-label={uiText('PS 插件')}>
  <p><strong>{uiText('离线资源包')}</strong> · PhotoCraft {paintPackageInfo.version}</p>
  <p role="status">{busy?(installed?uiText('正在卸载…'):uiText('正在安装 · {0}%', Math.floor(received/paintPackageInfo.size*100))):status==='checking'?uiText('正在检查本机安装…'):installed?uiText('已安装在当前设备，卸载会保留已保存的作品。'):uiText('从当前主机下载 · {0} MB', (paintPackageInfo.size/1e6).toFixed(1))}</p>
  <button type="button" className="button" disabled={busy||status==='checking'} onClick={()=>void change()}>{installed?uiText('移除离线包'):uiText('下载离线包')}</button>
  {typeof window!=='undefined'&&window.cloustraConsoleRoute&&!window.cloustraPaintPackage&&<small>{uiText('旧版桌面帐号会话重启后可能需要重装。桌面版 0.3.30 起可保留安装包。')}</small>}
  {error&&<p role="alert">{uiText(error)}</p>}
 </section>;
}
