import {connectInterfaceLanguage, useInterfaceLanguage} from '../language';
import React from 'react';
import {createRoot} from 'react-dom/client';
import {ConferenceApp} from './ConferenceApp';
import {applyTheme,readTheme,subscribeTheme} from '../theme';

applyTheme(readTheme());
subscribeTheme(()=>applyTheme(readTheme()));
document.title=document.documentElement.lang==='en'?'Cloustra Meetings':'云舱会议 · Cloustra';
function Client() {
  useInterfaceLanguage();
  return <ConferenceApp/>;
}
connectInterfaceLanguage(()=>createRoot(document.getElementById('root')!).render(<React.StrictMode><Client/></React.StrictMode>),window.cloustraCommunity);
