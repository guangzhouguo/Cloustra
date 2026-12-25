import '../browser-compat';
import {connectInterfaceLanguage, uiText, useInterfaceLanguage} from '../language';
import React from 'react';
import {createRoot} from 'react-dom/client';
import {SocialApp} from './App';
import {applyTheme,readTheme,subscribeTheme} from '../theme';
applyTheme(readTheme());
subscribeTheme(()=>applyTheme(readTheme()));
document.body.classList.add('account-social-page');
function Client() {
  const language=useInterfaceLanguage();
  React.useLayoutEffect(()=>{document.title=uiText('邻里会馆')+' · Cloustra';},[language]);
  return <SocialApp/>;
}
connectInterfaceLanguage(()=>createRoot(document.getElementById('root')!).render(<React.StrictMode><Client/></React.StrictMode>),window.cloustraCommunity);
