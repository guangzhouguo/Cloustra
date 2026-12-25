import {ITINERARY_CONTRACTS} from './itinerary.js';
import {ONLYOFFICE_CONTRACTS} from './onlyoffice.js';
import {FILE_SYNC_CONTRACTS} from './file-sync.js';
import {COPILOT_CONTRACTS} from './copilot.js';
import {FUEL_CONTRACTS} from './fuel.js';
import {MAIL_CONTRACTS} from './mail.js';
import {WEB_SPACES_CONTRACTS} from './web-spaces.js';
import {LOGIN_HANDOFF_CONTRACTS} from './login-handoff.js';
import {BROWSER_PAGES_CONTRACTS} from './browser-pages.js';
import {CODEX_SERVER_CONTRACTS} from './agent-workbench.js';
import {HOST_LIBRARY_CONTRACTS} from './host-library.js';
import {HUMAN_BROWSER_CONTRACTS} from './human-browser.js';
import {FRIEND_CONTRACTS} from './friends.js';
import {EXTENSION_CONTRACTS} from './extensions.js';
import {CLIPBOARD_CONTRACTS} from './clipboard.js';
import {WORKSPACE_CONTRACTS} from './workspace.js';
import {z} from 'zod';
import {type RemoteCall,type RemoteContract,routeId} from './contracts.js';
import {CORE_CONTRACTS,CORE_UPLOAD_CONTRACTS} from './core.js';
import {DOCUMENTS_CONTRACTS} from './documents.js';
import {PAINT_CONTRACTS} from './paint.js';
import {BROWSER_CONTRACTS} from './browser.js';
import {CODEX_CONTRACTS} from './codex.js';
import {CHATGPT_BROWSER_CONTRACTS} from './chatgpt-browser.js';
import {CHROME_RENDER_CONTRACTS} from './chrome-render.js';
import {CHROME_MEDIA_CONTRACTS} from './chrome-media.js';
import {CHROME_BROWSER_CONTRACTS} from './chrome-browser.js';
import {WORD_PROJECTION_CONTRACTS} from './word-projection.js';
import {BROWSER_PLUGIN_CONTRACTS} from './browser-plugin.js';
import {BROWSER_LAB_CONTRACTS} from './browser-lab.js';

/** Only operations with concrete shared handlers/finalizers are advertised. */
export const REMOTE_CONTRACTS:readonly RemoteContract[]=[...ITINERARY_CONTRACTS,...COPILOT_CONTRACTS,...ONLYOFFICE_CONTRACTS,...FILE_SYNC_CONTRACTS,...HOST_LIBRARY_CONTRACTS,...FUEL_CONTRACTS,...MAIL_CONTRACTS,...WEB_SPACES_CONTRACTS,...LOGIN_HANDOFF_CONTRACTS,...BROWSER_PAGES_CONTRACTS,...CODEX_SERVER_CONTRACTS,...HUMAN_BROWSER_CONTRACTS,...FRIEND_CONTRACTS,...CLIPBOARD_CONTRACTS,...EXTENSION_CONTRACTS,...WORKSPACE_CONTRACTS,...CORE_CONTRACTS,...CODEX_CONTRACTS,...CORE_UPLOAD_CONTRACTS,...DOCUMENTS_CONTRACTS,...PAINT_CONTRACTS,...BROWSER_CONTRACTS,...CHATGPT_BROWSER_CONTRACTS,...CHROME_BROWSER_CONTRACTS,...CHROME_MEDIA_CONTRACTS,...CHROME_RENDER_CONTRACTS,...WORD_PROJECTION_CONTRACTS,...BROWSER_LAB_CONTRACTS,...BROWSER_PLUGIN_CONTRACTS];
const byOperation=new Map(REMOTE_CONTRACTS.map(contract=>[contract.operation,contract]));
export function remoteContract(operation:string):RemoteContract|undefined{return byOperation.get(operation);}
// Older browsers identified UW writes with a transport envelope. Their original
// receipts stay readable; new writes have a domain-owned clientRequestId.
export function remoteReceiptOwner(call:Pick<RemoteCall,'operation'|'body'>){
 if((call.operation==='codex.answer'||call.operation==='codex.dismiss')&&
    !(call.body&&typeof call.body==='object'&&'clientRequestId' in call.body))return 'ledger';
 return remoteContract(call.operation)?.receiptOwner;
}
const strings=z.record(z.string(),z.string());
const wireSchema=z.object({operation:z.string().min(1).max(120),params:strings,query:strings,body:z.unknown().optional(),requestId:z.string().uuid().optional()}).strict();
const reserved=new Set(['headers','authorization','cookie','host','origin','accessMode','principal','csrfToken']);
function invalid():never {throw new z.ZodError([{code:'custom',path:[],message:'Invalid remote call'}]);}
export function validateRemoteCall(value:unknown):RemoteCall {
 const call=wireSchema.parse(value),contract=remoteContract(call.operation);if(!contract)invalid();
 if(Object.keys(call.query).some(key=>reserved.has(key)))invalid();
 for(const value of Object.values(call.params))routeId.parse(value);
 contract.params.parse(call.params);contract.query.parse(call.query);const body=contract.body.parse(call.body);
 // Existing receipt owners retain their exact business request identity. An
 // optional transport envelope cannot silently create a second identity.
 if(remoteReceiptOwner(call)==='domain'&&call.requestId){
  const domainId=body&&typeof body==='object'&&'clientRequestId' in body?body.clientRequestId:
   body&&typeof body==='object'&&'requestId' in body?body.requestId:call.query.uploadId;
  if(domainId!==undefined&&domainId!==call.requestId)invalid();
 }
 const encoded=JSON.stringify(call.body);
 if(encoded!==undefined&&new TextEncoder().encode(encoded).length>contract.bodyLimit)throw Object.assign(Error('请求内容过大。'),{status:413});
 return call;
}
function segments(path:string):string[]|null {
 if(!path.startsWith('/')||path.startsWith('//')||/[\\#\u0000-\u0020\u007f]/u.test(path))return null;
 try {
  const parts=path.split('/').slice(1).map(decodeURIComponent);
  return parts.some(value=>!value||value==='.'||value==='..'||/[/%\\\u0000-\u001f\u007f]/u.test(value))?null:parts;
 }catch{return null;}
}
function matchTemplate(template:string,parts:string[]):Record<string,string>|null {
 const pattern=template.split('/').slice(1);if(pattern.length!==parts.length)return null;
 const params:Record<string,string>={};
 for(let index=0;index<parts.length;index++){
  if(pattern[index].startsWith(':'))params[pattern[index].slice(1)]=parts[index];
  else if(pattern[index]!==parts[index])return null;
 }
 return params;
}
export function matchRemoteCall(method:string,path:string,body?:unknown):RemoteCall|null {
 const split=path.indexOf('?'),pathname=split<0?path:path.slice(0,split),parts=segments(pathname);
 if(!parts||path.includes('#'))return null;
 const query:Record<string,string>={};
 for(const [key,value] of new URLSearchParams(split<0?'':path.slice(split+1))){if(Object.hasOwn(query,key))return null;Object.defineProperty(query,key,{value,enumerable:true});}
 for(const contract of REMOTE_CONTRACTS){
  if(contract.method!==(method==='HEAD'?'GET':method))continue;
  const params=matchTemplate(contract.path,parts);if(!params)continue;
  try{return validateRemoteCall({operation:contract.operation,params,query,...(body===undefined?{}:{body})});}catch{return null;}
 }
 return null;
}
export type RemoteRouteCategory='business'|'control'|'cloud-only'|'static'|'local-only';
interface ClassifiedRoute {method:string;path:string;category:RemoteRouteCategory}
const routes=(category:RemoteRouteCategory,method:string,paths:string[]):ClassifiedRoute[]=>paths.map(path=>({category,method,path}));
/** Classification is separate from executable contracts: later domains cannot
 * claim capabilities until their actual handlers exist. Unknown routes fail closed. */
export const REMOTE_ROUTE_CLASSIFICATIONS:readonly ClassifiedRoute[]=[
 ...routes('local-only','GET',['/api/files/sync/local-tasks','/api/agent-tasks/jev-shadow','/api/unified-search/status','/api/unified-search/content/:id','/api/unified-search/files/:id']),
 ...routes('local-only','POST',['/api/orchestration/plans/connection-check','/api/unified-search/query','/api/unified-search/connection','/api/unified-search/sync','/api/unified-search/choose-folder','/api/unified-search/files/:id/verify','/api/unified-search/files/:id/:action']),
 ...routes('local-only','POST',['/api/files/sync/local-tasks','/api/files/sync/local-tasks/:id','/api/files/sync/local-tasks/:id/reauthorize','/api/files/sync/lock-account']),
 ...MAIL_CONTRACTS.map(c=>({method:c.method,path:c.path,category:'business' as const})),
 // Existing paired orchestration endpoints keep their HTTP authentication and
 // durable domain receipts. They do not advertise an unimplemented direct API.
 ...routes('cloud-only','GET',[
  '/api/agent-tasks','/api/agent-tasks/capabilities','/api/agent-tasks/files','/api/agent-tasks/:id','/api/agent-tasks/:id/events','/api/agent-tasks/:id/sessions','/api/agent-tasks/:id/preview',
  '/api/orchestration/overview','/api/orchestration/capabilities','/api/orchestration/runs','/api/orchestration/runs/:id',
  '/api/orchestration/acceptance/:kind/:id','/api/orchestration/acceptance/:kind/:id/evidence/:evidenceId',
  '/api/orchestration/smart/capabilities','/api/orchestration/smart/tasks','/api/orchestration/smart/tasks/:id',
  '/api/orchestration/code/capabilities','/api/orchestration/code/jobs','/api/orchestration/code/jobs/:id',
  '/api/orchestration/superagent/memory/sources','/api/orchestration/superagent/tasks/:id/memory','/api/orchestration/superagent/capabilities','/api/orchestration/superagent/tasks','/api/orchestration/superagent/tasks/:id',
  '/api/orchestration/plans/capabilities','/api/orchestration/plans/plans','/api/orchestration/plans/plans/:id',
  '/api/orchestration/plans/intake/status','/api/orchestration/plans/intake/tasks',
 ]),
 ...routes('cloud-only','POST',[
  '/api/agent-tasks','/api/agent-tasks/:id/actions','/api/agent-tasks/:id/guidance','/api/agent-tasks/:id/followups',
  '/api/orchestration/runs',...['resume','pause','cancel','acceptance'].map(action=>'/api/orchestration/runs/:id/'+action),
  ...['plan','rounds','reviews','repair'].map(action=>'/api/orchestration/acceptance/:kind/:id/'+action),
  '/api/orchestration/smart/preview','/api/orchestration/smart/tasks','/api/orchestration/smart/tasks/:id/actions',
  '/api/orchestration/code/previews','/api/orchestration/code/jobs','/api/orchestration/code/jobs/:id/actions',
  '/api/orchestration/superagent/preview','/api/orchestration/superagent/tasks','/api/orchestration/superagent/tasks/:id/actions',
  '/api/orchestration/plans/plans',...['actions','acceptance','revise'].map(action=>'/api/orchestration/plans/plans/:id/'+action),
  '/api/orchestration/plans/intake/tasks',...['cancel','resume'].map(action=>'/api/orchestration/plans/intake/tasks/:id/'+action),
 ]),
 ...routes('local-only','POST',['/api/orchestration/runs/:id/retry','/api/orchestration/runs/:id/inputs','/api/orchestration/smart/chatgpt/settings','/api/orchestration/smart/chatgpt/disconnect','/api/chatgpt-bridge/mcp','/api/gpt-plan-local/mcp']),
 ...routes('cloud-only','GET',['/api/download-transfers','/api/download-transfers/:id/ranges/:index']),
 ...routes('cloud-only','POST',['/api/download-transfers']),
 ...routes('cloud-only','DELETE',['/api/download-transfers/:id']),
 ...REMOTE_CONTRACTS.map(({method,path})=>({method,path,category:'business' as const})),
 ...routes('business','GET',[
 '/api/browser/history','/api/browser/jobs','/api/browser/jobs/:id','/api/browser/jobs/:id/verification','/api/browser/jobs/:id/downloads/:fileId',
 '/api/paint/files','/api/paint/file','/api/paint/source','/api/paint/overview','/api/paint/regions/:id/image','/api/paint/library','/api/paint/library/:id/file','/api/paint/library/:id/thumbnail',
 '/api/paint/layered/regions/:id/image','/api/paint/layered/:id','/api/paint/layered/:id/overview','/api/paint/layered/:id/export','/api/paint/layered/:id/export/file',
 '/api/uw/codex/sessions/:id','/api/uw/codex/sessions/:id/artifacts','/api/uw/pdf/:token/original','/api/uw/pdf/:token/page/:page',
 '/api/uw/codex/sessions/:threadId/documents','/api/uw/codex/sessions/:threadId/documents/:docId','/api/uw/codex/sessions/:threadId/documents/:docId/page-sizes','/api/uw/codex/sessions/:threadId/documents/:docId/pages/:page','/api/uw/codex/sessions/:threadId/documents/:docId/pages/:page/image','/api/uw/codex/sessions/:threadId/documents/:docId/download','/api/uw/codex/sessions/:threadId/documents/:docId/original/download','/api/uw/codex/sessions/:threadId/documents/:docId/native/download','/api/uw/codex/sessions/:threadId/documents/:docId/content',
 '/api/uw/codex/sessions/:threadId/documents/previews/:docId','/api/uw/codex/sessions/:threadId/documents/previews/:docId/page-sizes','/api/uw/codex/sessions/:threadId/documents/previews/:docId/pages/:page','/api/uw/codex/sessions/:threadId/documents/previews/:docId/pages/:page/image','/api/uw/codex/sessions/:threadId/documents/previews/:docId/download','/api/uw/codex/sessions/:threadId/documents/previews/:docId/original/download',
 ]),
 ...routes('business','POST',[
 '/api/browser/jobs','/api/browser/jobs/:id/messages','/api/browser/jobs/:id/respond','/api/browser/jobs/:id/refresh','/api/browser/jobs/:id/stop','/api/browser/jobs/:id/verification/input','/api/browser/jobs/:id/verification/continue','/api/browser/jobs/:id/verification/restart',
 '/api/paint/canvas','/api/paint/library/open','/api/paint/library/upload','/api/paint/regions','/api/paint/regions/:id/compose','/api/paint/layered/:id/export',
 '/api/uw/codex/sessions/:id/messages','/api/uw/codex/sessions/:id/tasks/:taskId/stop',
 ...['refresh','resolve','preview','open','upload',':docId/membership',':docId/content',':docId/save',':docId/send'].map(suffix=>'/api/uw/codex/sessions/:threadId/documents/'+suffix),
 ]),
 ...routes('business','DELETE',['/api/paint/library/:id']),
 ...routes('control','GET',['/api/host-screen/status','/api/credentials','/api/credentials/control','/api/office-preview','/api/credentials/website-passwords','/api/credentials/model-setup']),
 ...routes('control','POST',['/api/office-preview','/api/credentials/website-passwords','/api/credentials/model-setup','/api/credentials/control/enroll','/api/credentials/control/challenge','/api/credentials/control/mutate']),
 ...routes('local-only','GET',['/api/office-components']),
 ...routes('local-only','POST',['/api/office-components','/api/credentials/control/approve-local']),
 ...routes('cloud-only','GET',['/api/phone-devices','/api/phone-devices/:id/chat','/api/phone-devices/:id/conversation']),
 ...routes('cloud-only','POST',['/api/device-name','/api/phone-devices/:id/name','/api/phone-devices/enroll','/api/phone-devices/:id/chat','/api/phone-devices/:id/poll','/api/phone-devices/:id/receipt','/api/phone-devices/:id/pause','/api/phone-devices/:id/catalog','/api/phone-devices/:id/desk']),
 ...routes('local-only','POST',['/api/credentials/mac-request-live','/api/credentials/challenge','/api/credentials/save','/api/credentials/remove','/api/credentials/agent']),
 ...routes('control','POST',['/api/host-screen/challenge','/api/host-screen/lock','/api/host-screen/wake','/api/host-screen/unlock','/api/host-screen/quick-unlock']),
 ...routes('local-only','POST',['/api/host-screen/permissions','/api/host-screen/remember','/api/host-screen/forget']),
 ...routes('control','GET',['/api/direct/capabilities','/api/mobile/access']),
 ...routes('control','GET',['/api/notifications']),
 ...routes('control','POST',['/api/notifications/subscribe','/api/notifications/preferences','/api/notifications/unsubscribe','/api/notifications/test']),
 ...routes('control','POST',['/api/mobile/pair','/api/mobile/logout','/api/direct/peers','/api/direct/peers/:id/signal','/api/direct/peers/:id/renew']),
 ...routes('control','DELETE',['/api/direct/peers/:id']),
 ...routes('cloud-only','POST',['/api/cloud/messages','/api/cloud/cancel','/api/cloud/logout','/api/upload-diagnostics','/api/upload-transfers','/api/upload-transfers/:id/complete']),
 ...routes('cloud-only','GET',['/api/upload-transfers/:id','/api/cloud/state']),...routes('cloud-only','PUT',['/api/upload-transfers/:id/chunks/:index']),
 ...routes('local-only','GET',['/api/upload-receipts/:id','/api/public/admin','/api/mobile/admin','/api/computers','/api/computers/setup','/api/computers/admin']),
 ...routes('local-only','POST',['/api/host/recheck','/api/host/codex-connection','/api/host/antigravity-sidecar','/api/host/antigravity-open','/api/host/antigravity-read-request','/api/host/antigravity-guide','/api/apps/codex/bridge/setup','/api/apps/:app/open','/api/apps/:app/desktop','/api/public/admin/password','/api/public/admin/invite','/api/public/admin/revoke','/api/mobile/admin/enable','/api/mobile/admin/code','/api/mobile/admin/fixed-code','/api/mobile/admin/revoke','/api/computers/admin/invite','/api/computers/admin/revoke','/api/computers/restart','/api/computers/enroll','/api/developer/releases','/api/developer/selection','/api/developer/enabled']),
];
export function classifyRemoteRoute(method:string,path:string):RemoteRouteCategory|null {
 if(!/^\/api(?:\/|$)/i.test(path))return path.startsWith('/')&&!path.startsWith('//')&&['GET','HEAD'].includes(method)?'static':null;
 const parts=segments(path);if(!parts)return null;
 return REMOTE_ROUTE_CLASSIFICATIONS.find(route=>route.method===(method==='HEAD'?'GET':method)&&matchTemplate(route.path,parts))?.category??null;
}
export function assertRemoteRouteCoverage(routes:readonly {method:string;path:string}[]):void {
 const unknown=routes.filter(route=>!classifyRemoteRoute(route.method,route.path));
 if(unknown.length)throw Error('Unclassified remote routes: '+unknown.map(route=>route.method+' '+route.path).join(', '));
}
