import './browser-compat';
import {connectInterfaceLanguage, uiText, useInterfaceLanguage, type ViewLanguageSource} from './language';
import {connectDesktopView} from './desktop-workspace-view';
import {restoreAndroidView,publishAndroidLanguage} from './android-workspace-view';
import {isSocialPage} from './account-social/route';
import {isBrowserWorkspace} from './web-workspace';
import {SessionFileLocation} from './SessionFileLocation';
import React,{lazy,Suspense} from 'react';
const SocialApp=lazy(()=>import('./account-social/App').then(m=>({default:m.SocialApp})));
import ReactDOM from 'react-dom/client';
import { App } from './App';
import {SetupDialog} from './SetupCenter';
const CredentialVault=lazy(()=>import('./CredentialVault').then(m=>({default:m.CredentialVault})));
declare global {
  interface Window {cloustraKeyringOverlay?:ViewLanguageSource & {mode:'credentials'|'model';close():Promise<boolean>}}
}
const overlay=window.cloustraKeyringOverlay;
if(overlay)document.documentElement.classList.add('keyring-overlay');
const ToolWindowShell=lazy(()=>import('./ToolWindowShell').then(m=>({default:m.ToolWindowShell})));
import { useMobileViewport } from './mobile';
import './styles.css';
import './mobile.css';
import './compact-composer.css';
import './mobile-navigation.css';
import './tablet.css';
import './theme.css';
import {ThemeProvider} from './ThemeToggle';
import {applyTheme, readTheme} from './theme';

restoreAndroidView();
applyTheme(readTheme());

// Share one loading state across both chunks. A quick open paints only the
// actual dialog, while slower loads still let the user dismiss the overlay.
function OverlayPending({model,close}:{model:boolean;close:()=>void}){
  const [visible,setVisible]=React.useState(false);
  React.useEffect(()=>{
    const timer=setTimeout(()=>setVisible(true),450);
    return ()=>clearTimeout(timer);
  },[]);
  if(!visible)return null;
  return <SetupDialog title={uiText(model?'云舱模型':'账号与密钥')} onClose={close} className={model?'vault-model-dialog':undefined}>
    <p role="status">{uiText(model?'正在读取模型设置…':'正在连接你的主机…')}</p>
  </SetupDialog>;
}

function Client() {
  const language=useInterfaceLanguage();
  React.useEffect(()=>publishAndroidLanguage(language),[language]);
  useMobileViewport();
  // A dedicated trusted view covers the current workspace. Never initialize
  // the local workspace, route history or account switcher inside this view.
  if(overlay){
    if(new URLSearchParams(location.search).get('keyringOverlay')!=='1')return null;
    const close=()=>void overlay.close();
    const model=overlay.mode==='model';
    return <ThemeProvider><Suspense fallback={<OverlayPending model={model} close={close}/>}>
      {model?<CredentialVault modelOnly onClose={close}/>:
        <SetupDialog title={uiText('账号与密钥')} onClose={close}><CredentialVault/></SetupDialog>}
    </Suspense></ThemeProvider>;
  }
  return <ThemeProvider><SessionFileLocation/>{isSocialPage()?<Suspense fallback={<p role="status">{uiText('正在打开云舱消息…')}</p>}><SocialApp/></Suspense>:new URLSearchParams(window.location.search).has('butlerToolWindow')?<Suspense fallback={<p role="status">{uiText('正在打开工具…')}</p>}><ToolWindowShell/></Suspense>:<App browserWorkspace={isBrowserWorkspace()}/>}</ThemeProvider>;
}

const render=()=>{
  connectInterfaceLanguage(()=>ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><Client/></React.StrictMode>),overlay);
};
if(window.cloustraWorkspaceView)void connectDesktopView().then(render);
else render();
