import {useSyncExternalStore} from 'react';

// On touch screens the short screen edge survives rotation, split view and a
// soft keyboard. A narrow mouse-only window can still use the compact shell.
export const phoneWorkspaceQuery = '(any-pointer:coarse) and (max-device-width:599px), ' +
  '(any-pointer:coarse) and (max-device-height:599px), (max-width:599px) and (not (any-pointer:coarse))';

export function isPhoneWorkspace(view:Window|undefined=typeof window==='undefined'?undefined:window) {
  return !!view?.matchMedia?.(phoneWorkspaceQuery).matches;
}

function subscribeViewport(update:()=>void){
  const media=window.matchMedia?.(phoneWorkspaceQuery);
  media?.addEventListener('change',update);
  return ()=>media?.removeEventListener('change',update);
}
export function usePhoneWorkspace(){return useSyncExternalStore(subscribeViewport,isPhoneWorkspace,()=>false);}
