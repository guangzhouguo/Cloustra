import {computerBasePath} from '../computer-scope';
import {OPEN_CHATGPT_BROWSER} from '../chatgpt-browser-navigation';
import {PAINT_OPEN,canPaintDocument} from '../paint-events';
import {SETUP_OPEN} from '../SetupCenter';
import type {AppWorkspaceSession} from '../../shared/agent-workspace';
import type {UwDocument} from '../../shared/uw-documents';
export const OFFICE_NAVIGATION='cloustra-office-navigation';
export const officeNavigationEvents=[OPEN_CHATGPT_BROWSER,PAINT_OPEN,SETUP_OPEN];
/** Called only after the parent verifies exact origin, source frame, and mapped session. */
export function relayOfficeNavigation(data:{kind?:unknown;detail?:unknown},session:AppWorkspaceSession){
 if(data.kind===SETUP_OPEN){window.dispatchEvent(new Event(SETUP_OPEN));return;}
 const detail=data.detail as {computer?:unknown;sessionId?:unknown;document?:Partial<UwDocument>}|undefined;
 if(!detail||detail.computer!==computerBasePath())return;
 if(data.kind===OPEN_CHATGPT_BROWSER){
  if(detail.sessionId!==session.id&&detail.sessionId!==session.nativeThreadId)return;
  window.dispatchEvent(new CustomEvent(OPEN_CHATGPT_BROWSER,{detail}));
 }else if(data.kind===PAINT_OPEN){
  const doc=detail.document;
  if(!doc||typeof doc.id!=='string'||!doc.id||typeof doc.threadId!=='string'||typeof doc.name!=='string'||typeof doc.downloadUrl!=='string'||!canPaintDocument(doc as UwDocument))return;
  window.dispatchEvent(new CustomEvent(PAINT_OPEN,{detail}));
 }
}
