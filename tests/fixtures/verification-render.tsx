import React from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserVerificationDialog,createBrowserVerificationSession} from '../../src/client/BrowserVerification';
import {setToken} from '../../src/client/api';
import type {BrowserJob} from '../../src/shared/browser';
import '../../src/client/styles.css';
import '../../src/client/browser.css';

setToken('render-fixture');
const job:BrowserJob=(window as any).verificationFixture??{id:'render-job',requestId:'render-request',request:'Synthetic render test',model:'deepseek-v4-flash',status:'waiting',step:1,progress:'',view:null,sources:[],artifacts:[],error:null,createdAt:'2026-10-14',updatedAt:'2026-10-14',verification:{id:'render-verification',provider:'google',origin:'https://www.google.com'}};
createRoot(document.getElementById('root')!).render(<BrowserVerificationDialog createSession={new URLSearchParams(location.search).has('live')?undefined:createBrowserVerificationSession} job={job} disabled={false} onClose={()=>{(window as any).verificationClosed=true;}} onJobUpdated={value=>{(window as any).verificationUpdatedJob=value;}} validateJob={value=>value as BrowserJob}/>);
