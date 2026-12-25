import {OFFICE_WORKSPACE_ID as threadId} from '../shared/office-workspace';
import {apiPost} from './api';
import {computerBasePath} from './computer-scope';
import {MAGIC_SPACE_CHANGED,validateMagicSpace} from './magic-space-client';
import {createSyncScheduler} from './session-sync';
import {subscribeSyncEvents} from './sync-events';
import {documentBase} from './uw-document-client';

async function refreshDocuments(signal:AbortSignal){
 const base=computerBasePath();
 const response=await apiPost(documentBase(threadId)+'/refresh',{},undefined,signal);
 if(signal.aborted||base!==computerBasePath())return;
 const items=validateMagicSpace(response,threadId);
 window.dispatchEvent(new CustomEvent(MAGIC_SPACE_CHANGED,{detail:{threadId,items}}));
}

// The tab host owns one subscription, including during a reconnect.
export function subscribeOfficeDocuments(run=refreshDocuments){
 const scheduler=createSyncScheduler({run,intervalMs:null});
 const unsubscribe=subscribeSyncEvents('documents',threadId,()=>scheduler.trigger());
 return ()=>{unsubscribe();scheduler.stop();};
}
