import {computerBasePath,computerStorageKey} from './computer-scope';

export const UW_PENDING_OPEN='butler-uw-pending-open';
export function openUwPending(threadId:string,anchor?:HTMLButtonElement) {
  window.dispatchEvent(new CustomEvent(UW_PENDING_OPEN,{detail:{computer:computerBasePath(),threadId,anchor}}));
}
// Old clients stored manual desktop reminders. They are not actionable work;
// the host's question state is authoritative, including pending delivery.
export function clearLegacyDesktopChecks(threadId:string) {
  try {
    const prefix=computerStorageKey(`codex-desktop-check:v1:${encodeURIComponent(threadId)}:`);
    for(let index=localStorage.length-1;index>=0;index--){
      const key=localStorage.key(index);if(key?.startsWith(prefix))localStorage.removeItem(key);
    }
  }catch{/* Unavailable storage must not prevent answering on the phone. */}
}
