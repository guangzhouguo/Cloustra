import {classifyRemoteRoute} from '../shared/remote/registry.js';
import {managedSessionContracts,WORKSPACE_CONTRACTS} from '../shared/remote/workspace.js';
import type {ManagedSessionAgent} from '../shared/agent-workspace.js';
import type {RemoteContract} from '../shared/remote/contracts.js';
import {MAIL_CONTRACTS} from '../shared/remote/mail.js';
// Explicitly opt in executable mail operations. OAuth start/status additionally
// require a configured callback and device ownership in the mail coordinator.
const publicMailOperations=new Set(['mail.capabilities','mail.accounts','mail.webRoom','mail.webMessage','mail.webOpen','mail.webSave','mail.webRemove','mail.connect','mail.remove','mail.agent','mail.folders','mail.messages','mail.message','mail.flags','mail.attachment','mail.import','mail.drafts','mail.draft','mail.saveDraft','mail.preview','mail.send','mail.sendReceipt','mail.sends','mail.oauthStart','mail.oauthStatus']);
// Public access is opt-in even when a provider is registered locally.
// Keep app launch and any future operations outside this list.
const publicProviders=new Set<ManagedSessionAgent>(['zcode','antigravity']);
export const publicSessionProvider=(provider:ManagedSessionAgent)=>publicProviders.has(provider);
const publicAgentRoutes=managedSessionContracts.flatMap(({provider,routes})=>publicProviders.has(provider)
 ?[routes.options,routes.nativeStatus,routes.nativeConnect,routes.status,routes.connect,routes.send,routes.stop]:[]);
function compilePublicRoutes(contracts:RemoteContract[]){return contracts.map(contract=>{
 const names:string[]=[];
 const pattern=contract.path.split('/').map(part=>{if(part.startsWith(':')){names.push(part.slice(1));return '([^/]+)';}return part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');}).join('/');
 return {contract,names,pattern:new RegExp('^'+pattern+'$')};
});}
const mailRoutes=compilePublicRoutes(MAIL_CONTRACTS.filter(contract=>publicMailOperations.has(contract.operation)));
const workspaceRoutes=compilePublicRoutes([
 ...publicAgentRoutes,
 ...WORKSPACE_CONTRACTS.filter(route=>(route.operation==='workspace.renameSession'||route.operation==='workspace.renameProject')&&route.method==='POST'),
]);
function isPublicRoute(routes:ReturnType<typeof compilePublicRoutes>,method:string,path:string){
 return routes.some(({contract,names,pattern})=>{
  if(contract.method!==(method==='HEAD'?'GET':method))return false;
  const match=pattern.exec(path);if(!match)return false;
  try{return contract.params.safeParse(Object.fromEntries(names.map((name,index)=>[name,decodeURIComponent(match[index+1])]))).success;}catch{return false;}
 });
}
/** Explicit public API surface. Adding a local route does not expose it online. */
const readRoutes = [
  /^\/api\/phone-devices(?:\/[a-f0-9-]{36}\/(?:chat|conversation))?$/,
  /^\/api\/credentials\/control$/,
  /^\/api\/codex-teams(?:\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/,
  /^\/api\/codex-teams\/[a-f0-9-]{36}\/artifacts\/t[1-8]\/(?:csv|svg)$/,
  /^\/api\/personal\/(?:ledger|reminders|claims|yearbook)$/,
  /^\/api\/personal\/reminders\/device$/,
  /^\/api\/personal\/claims\/file\/[a-f0-9]{64}$/,
  /^\/api\/collections$/,
  /^\/api\/itinerary$/,
  /^\/api\/files\/sync(?:\/session|\/bindings\/[a-f0-9-]{36}\/(?:state|snapshot|changes|uploads\/[a-f0-9-]{36}|files\/[a-f0-9-]{36}\/(?:manifest|blocks\/\d+)))?$/,
  /^\/api\/files(?:\/(?:sources|sessions|session-download|[a-f0-9-]{36}(?:\/(?:preview|download|history))?))?$/,
  /^\/api\/copilot\/turns\/[a-f0-9-]{36}\/first-sentence$/i,
  /^\/api\/fuel\/portal$/,
  /^\/api\/workspace\/session-reads$/,
  /^\/api\/workspace\/town-(?:room-)?layout$/,
  /^\/api\/web-spaces(?:\/[a-f0-9-]{36}(?:\/(?:files\/[a-f0-9-]{36}|sources(?:\/[a-f0-9-]{36})?|shares))?)?$/,
  /^\/api\/agent-tasks(?:\/(?:capabilities|files|(?:text|code|plan|super|legacy):[A-Za-z0-9_.:-]{1,200}(?:\/(?:events|sessions|preview))?))?$/,
  /^\/api\/orchestration\/plans\/intake\/(?:status|tasks)$/,
  /^\/api\/orchestration\/acceptance\/(?:super|text|code|plan|legacy)\/[A-Za-z0-9_.:-]{1,200}(?:\/evidence\/[a-f0-9-]{36})?$/,
  /^\/api\/orchestration\/plans\/(?:capabilities|plans(?:\/[a-f0-9-]{36})?)$/,
  /^\/api\/orchestration\/smart\/(?:capabilities|tasks(?:\/[a-f0-9-]{36})?)$/,
  /^\/api\/orchestration\/superagent\/(?:capabilities|memory\/sources|tasks(?:\/[a-f0-9]{32}(?:\/memory)?)?)$/,
  /^\/api\/orchestration\/(?:overview|capabilities|runs(?:\/[A-Za-z0-9_.:-]{1,200})?)$/,
  /^\/api\/orchestration\/code\/(?:capabilities|jobs(?:\/[a-f0-9-]{36})?)$/,
  /^\/api\/browser\/login$/,
  /^\/api\/browser\/pages$/,
  /^\/api\/codex-server(?:\/account)?$/,
  /^\/api\/codex-server\/sessions\/[a-f0-9-]{36}(?:\/sync)?$/,
  /^\/api\/browser\/human$/,
  /^\/api\/download-transfers(?:\/[a-f0-9-]{36}\/ranges\/\d+)?$/,
  /^\/api\/host-screen\/status$/,
  /^\/api\/credentials$/,
  /^\/api\/office-preview$/,
  /^\/api\/credentials\/website-passwords$/,
  /^\/api\/credentials\/model-setup$/,
  /^\/api\/friends$/,
  /^\/api\/browser-lab\/status$/,
  /^\/api\/browser-plugin\/(?:status|certificate)$/,
  /^\/api\/uw\/codex\/sessions\/[a-f0-9-]{36}\/documents\/manager\/preferences$/,
  /^\/api\/uw\/codex\/sessions\/[a-f0-9-]{36}\/documents\/inputs\/(?:capabilities|[a-f0-9-]{36})$/,
  /^\/api\/onlyoffice\/(?:status|sessions\/[a-f0-9-]{36}(?:\/recovery|\/view\/state)?)$/,
  /^\/api\/experiments\/word-projection(?:\/source)?$/,
  /^\/api\/browser\/chrome\/status$/,
  /^\/api\/browser\/chatgpt$/,
  /^\/api\/notifications$/,
  /^\/api\/apps\/codex\/desktop-mode$/,
  /^\/api\/uw\/chatgpt\/connection$/,
  /^\/api\/uw\/chatgpt\/sessions\/[a-f0-9-]{36}$/,
  /^\/api\/workspace\/(?:projects|sessions)\/[a-f0-9-]{36}\/record$/,
  /^\/api\/browser\/jobs\/[a-f0-9-]{36}\/record$/,
  /^\/api\/uw\/codex\/sessions\/[a-f0-9-]{36}\/messages\/[a-f0-9-]{36}\/(?:text|source)$/,
  /^\/api\/messages(?:\/[a-f0-9-]{36}\/text)?$/,
  /^\/api\/workspace\/codex\/sessions\/[^/]+\/settings$/,
  /^\/api\/mutation-receipts\/[a-f0-9-]{36}$/,
  /^\/api\/workspace\/directory$/,
  /^\/api\/workspace\/projects\/[a-f0-9-]{36}\/(?:codex\/sessions|zcode\/models)$/,
  /^\/api\/workspace\/projects\/[a-f0-9-]{36}\/session-options$/,
  /^\/api\/workspace\/imports$/,
  /^\/api\/workspace\/sessions\/[a-f0-9-]{36}(?:\/(?:sync|history|search|coordination))?$/,
  /^\/api\/direct\/capabilities$/,
  /^\/api\/host\/capabilities$/,
  /^\/api\/host\/files(?:\/(?:preview|download))?$/,
  /^\/api\/clipboard\/status$/,
  /^\/api\/developer\/status$/,
  /^\/api\/browser\/history$/,
  /^\/api\/browser\/jobs\/[a-f0-9-]{36}\/verification$/,
  /^\/api\/browser\/jobs(?:\/[a-f0-9-]{36}(?:\/downloads\/[a-f0-9-]{36})?)?$/,
  /^\/api\/paint\/layered\/regions\/[a-f0-9-]{36}\/image$/,
  /^\/api\/paint\/layered\/[a-f0-9-]{36}(?:\/(?:overview|export(?:\/file)?))?$/,
  /^\/api\/paint\/library(?:\/[a-f0-9-]{36}\/(?:file|thumbnail))?$/,
  /^\/api\/paint\/regions\/[a-f0-9-]{36}\/image$/,
  /^\/api\/paint\/(?:files|file|source|overview)$/,
  /^\/api\/(?:health|bootstrap|system|apps|sessions)$/,
  /^\/api\/(?:attachments|session-images|sessions)\/[^/]+$/,
  /^\/api\/apps\/codex\/(?:bridge|activation|sidebar|projects|account)$/,
  /^\/api\/apps\/(?:butler|chatgpt|codex|zcode)\/sessions(?:\/[^/]+)?$/,
  /^\/api\/apps\/codex\/sessions\/[^/]+\/(?:deliveries|sync|history|interactions|queue|settings)$/,
  /^\/api\/apps\/codex\/sessions\/[a-f0-9-]{36}\/(?:interactions\/submissions|stop)\/[a-f0-9-]{36}$/i,
  /^\/api\/upload-transfers\/[^/]+$/,
  /^\/api\/uw\/codex\/sessions\/[^/]+(?:\/artifacts)?$/,
  /^\/api\/uw\/pdf\/[^/]+\/(?:original|page\/[1-3])$/,
  /^\/api\/uw\/codex\/sessions\/[^/]+\/documents$/,
  /^\/api\/uw\/codex\/sessions\/[^/]+\/documents\/(?:previews\/)?[^/]+(?:\/(?:text|page-sizes|pages\/\d+(?:\/image)?|download|original\/download))?$/,
  /^\/api\/uw\/codex\/sessions\/[^/]+\/documents\/[^/]+\/background\/(?:page-sizes|pages\/\d+(?:\/image)?)$/,
  /^\/api\/uw\/codex\/sessions\/[^/]+\/documents\/[^/]+\/(?:native\/download|content|text)$/,
  /^\/api\/uw\/codex\/sessions\/[a-f0-9-]{36}\/documents\/[a-f0-9-]{36}\/word-assistance$/,
  /^\/api\/uw\/codex\/sessions\/[a-f0-9-]{36}\/documents\/[a-f0-9-]{36}\/history(?:\/[a-f0-9-]{36})?$/,
];
const postRoutes = [
  /^\/api\/device-name$/,
  /^\/api\/phone-devices\/(?:enroll|[a-f0-9-]{36}\/(?:chat|poll|receipt|pause|name|catalog|desk))$/,
  /^\/api\/credentials\/control\/(?:enroll|challenge|mutate)$/,
  /^\/api\/codex-teams(?:\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/actions)?$/,
  /^\/api\/apps\/codex\/sessions\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/voice\/(?:start|keepalive|stop)$/,
  /^\/api\/personal\/(?:ledger|reminders(?:\/(?:check|device))?|claims(?:\/file)?|yearbook|assist)$/,
  /^\/api\/itinerary$/,
  /^\/api\/collections(?:\/(?:device|assistant))?$/,
  /^\/api\/itinerary\/device$/,
  /^\/api\/itinerary\/assistant$/,
  /^\/api\/onlyoffice\/sessions$/,
  /^\/api\/onlyoffice\/sessions\/[a-f0-9-]{36}\/view\/(?:start|next|frame|presented|input|pause|close)$/,
  /^\/api\/files\/sync\/recover$/,
  /^\/api\/files\/sync\/bindings(?:\/[a-f0-9-]{36}(?:\/(?:ack|rebind|uploads|delete|uploads\/[a-f0-9-]{36}\/commit))?)?$/,
  /^\/api\/files\/sync\/conflicts\/[a-f0-9-]{36}\/resolve$/,
  /^\/api\/files\/(?:actions|import|upload|draft|bookmark)$/,
  /^\/api\/files\/[a-f0-9-]{36}\/session$/,
  /^\/api\/copilot\/(?:turn|transcribe)$/,
  /^\/api\/workspace\/session-reads$/,
  /^\/api\/workspace\/town-(?:room-)?layout$/,
  /^\/api\/web-spaces(?:\/[a-f0-9-]{36}(?:\/(?:files|sources|suggestions\/(?:request|apply)|shares(?:\/[a-f0-9-]{36}(?:\/revoke)?)?))?)?$/,
  /^\/api\/agent-tasks(?:\/(?:text|code|plan|super|legacy):[A-Za-z0-9_.:-]{1,200}\/(?:actions|guidance|followups))?$/,
  /^\/api\/orchestration\/plans\/intake\/tasks(?:\/[a-f0-9-]{36}\/(?:cancel|resume))?$/,
  /^\/api\/orchestration\/acceptance\/(?:super|text|code|plan|legacy)\/[A-Za-z0-9_.:-]{1,200}\/(?:plan|rounds|reviews|repair)$/,
  /^\/api\/orchestration\/plans\/plans(?:\/[a-f0-9-]{36}\/(?:actions|acceptance|revise))?$/,
  /^\/api\/orchestration\/smart\/(?:preview|tasks(?:\/[a-f0-9-]{36}\/actions)?)$/,
  /^\/api\/orchestration\/superagent\/(?:preview|tasks(?:\/[a-f0-9]{32}\/actions)?)$/,
  /^\/api\/orchestration\/runs(?:\/[A-Za-z0-9_.:-]{1,200}\/(?:resume|pause|cancel|acceptance))?$/,
  /^\/api\/orchestration\/code\/(?:previews|jobs(?:\/[a-f0-9-]{36}\/actions)?)$/,
  /^\/api\/browser\/chrome\/interactions\/(?:open|release|close-window)$/,
  /^\/api\/codex-server\/(?:connect|sessions)$/,
  /^\/api\/codex-server\/sessions\/[a-f0-9-]{36}\/(?:messages|settings|stop|answer)$/,
  /^\/api\/browser\/login\/(?:claim|complete|detach|cancel)$/,
  /^\/api\/download-transfers$/,
  /^\/api\/host-screen\/(?:challenge|lock|wake|unlock|quick-unlock)$/,
  /^\/api\/friends\/(?:invites|connect)$/,
  /^\/api\/friends\/[a-f0-9-]{36}\/(?:messages|grant|tasks)$/,
  /^\/api\/friends\/tasks\/[a-f0-9-]{36}\/stop$/,
  /^\/api\/browser-lab\/(?:open|stop)$/,
  /^\/api\/browser-plugin\/(?:open|stop)$/,
  /^\/api\/uw\/codex\/sessions\/[a-f0-9-]{36}\/documents\/inputs$/,
  /^\/api\/experiments\/word-projection\/operations$/,
  /^\/api\/browser\/chrome\/render\/(?:mode|next|frame|presented|input|pause)$/,
  /^\/api\/browser\/chrome\/(?:tabs\/(?:open|close|takeover)|source|command|snapshot|updates|resource|network|website-fill)$/,
  /^\/api\/browser\/chrome\/media\/(?:read|write)$/,
  /^\/api\/office-preview$/,
  /^\/api\/credentials\/website-passwords$/,
  /^\/api\/credentials\/model-setup$/,
  /^\/api\/browser\/chatgpt\/window\/(?:open|frame|input|close)$/,
  /^\/api\/browser\/chatgpt\/verify\/(?:start|continue)$/,
  /^\/api\/notifications\/(?:subscribe|preferences|unsubscribe|test)$/,
  /^\/api\/apps\/codex\/desktop-mode$/,
  /^\/api\/uw\/chatgpt\/connection\/(?:api-key|settings|sign-in|disconnect)$/,
  /^\/api\/uw\/chatgpt\/sessions\/[a-f0-9-]{36}\/(?:messages|native)$/,
  /^\/api\/uw\/chatgpt\/sessions\/[a-f0-9-]{36}\/requests\/[a-f0-9-]{36}\/stop$/,
  /^\/api\/workspace\/codex\/sessions\/[^/]+\/settings$/,
  /^\/api\/workspace\/(?:projects|sessions)$/,
  /^\/api\/workspace\/imports$/,
  /^\/api\/workspace\/projects\/reorder$/,
  /^\/api\/workspace\/projects\/[a-f0-9-]{36}\/(?:remove|restore|main)$/,
  /^\/api\/workspace\/sessions\/[a-f0-9-]{36}\/coordination\/(?:messages|actions)$/,
  /^\/api\/workspace\/sessions\/[a-f0-9-]{36}\/(?:connect|archive)$/,
  /^\/api\/direct\/peers(?:\/[a-f0-9-]{36}\/(?:signal|renew))?$/,
  /^\/api\/uw\/codex\/sessions\/[^/]+\/documents\/library\/add$/,
  /^\/api\/uw\/codex\/sessions\/[^/]+\/documents\/manager\/(?:settings|preferences|open)$/,
  /^\/api\/clipboard\/(?:read|write|board(?:\/(?:text|upload|remove|items\/[a-f0-9-]{36}))?)$/,
  /^\/api\/browser\/jobs\/[a-f0-9-]{36}\/verification\/(?:input|continue|restart)$/,
  /^\/api\/browser\/jobs(?:\/[a-f0-9-]{36}\/(?:respond|refresh|stop|messages))?$/,
  /^\/api\/apps\/codex\/account\/reset-credits\/consume$/,
  /^\/api\/paint\/layered\/[a-f0-9-]{36}\/export$/,
  /^\/api\/paint\/library\/(?:open|upload)$/,
  /^\/api\/paint\/canvas$/,
  /^\/api\/paint\/regions(?:\/[a-f0-9-]{36}\/compose)?$/,
  /^\/api\/apps\/codex\/(?:projects|sessions)$/,
  /^\/api\/(?:chat|settings|context|upload-diagnostics|upload-transfers)$/,
  /^\/api\/tasks\/[^/]+\/stop$/,
  /^\/api\/apps\/(?:butler|chatgpt|codex|zcode)\/context$/,
  /^\/api\/apps\/codex\/sessions\/[^/]+\/(?:messages|stop|continue|fork|rename|delete|interactions\/(?:answer|dismiss|auto-approval|activity)|queue\/action|settings)$/,
  /^\/api\/upload-transfers\/[^/]+\/complete$/,
  /^\/api\/uw\/codex\/sessions\/[^/]+\/messages$/,
  /^\/api\/uw\/codex\/sessions\/[^/]+\/tasks\/[^/]+\/stop$/,
  // These open documents in Butler; they do not launch desktop applications.
  /^\/api\/uw\/apps\/(?:zcode|chatgpt|butler|paint)\/sessions\/[^/]+\/file-location$/,
  /^\/api\/uw\/codex\/sessions\/[^/]+\/documents\/(?:refresh|resolve|location|preview|open|upload)$/,
  /^\/api\/uw\/codex\/sessions\/[^/]+\/documents\/[^/]+\/(?:membership|content|text|native|save|send)$/,
  /^\/api\/uw\/codex\/sessions\/[a-f0-9-]{36}\/documents\/[a-f0-9-]{36}\/word-assistance$/,
  /^\/api\/uw\/codex\/sessions\/[a-f0-9-]{36}\/documents\/[a-f0-9-]{36}\/history\/(?:restore|discard|apply-result)$/,
];

export function isPublicPairingRoute(method:string,path:string):boolean {
  return (method === 'GET' && path === '/api/mobile/access') || (method === 'POST' && path === '/api/mobile/pair');
}

export function isPublicPolicyRoute(method:string,path:string):boolean {
  if(path==='/api/mail'||path.startsWith('/api/mail/'))return isPublicRoute(mailRoutes,method,path);
  if(path.startsWith('/api/workspace/')&&/^[a-z0-9/-]+$/.test(path)&&isPublicRoute(workspaceRoutes,method,path))return true;
  if(method==='DELETE'&&/^\/api\/download-transfers\/[a-f0-9-]{36}$/.test(path))return true;
  if (isPublicPairingRoute(method,path)) return true;
  if (method === 'POST' && path === '/api/mobile/logout') return true;
  // Static files and the SPA shell contain no session data. Restrict their methods too.
  if (!/^\/api(?:\/|$)/i.test(path)) return method === 'GET' || method === 'HEAD';
  if (method === 'GET' || method === 'HEAD') return readRoutes.some(route => route.test(path));
  if (method === 'POST') return postRoutes.some(route => route.test(path));
  if (method === 'DELETE' && /^\/api\/direct\/peers\/[a-f0-9-]{36}$/.test(path)) return true;
  if (method === 'DELETE') return /^\/api\/paint\/library\/[a-f0-9-]{36}$/.test(path);
  return method === 'PUT' && (/^\/api\/upload-transfers\/[^/]+\/chunks\/\d+$/.test(path)||/^\/api\/files\/sync\/bindings\/[a-f0-9-]{36}\/uploads\/[a-f0-9-]{36}\/blocks\/\d+$/.test(path));
}

/** Both the deployed allowlist and explicit route classification must agree. */
export function isAllowedPublicRequest(method:string,path:string):boolean {
 const category=classifyRemoteRoute(method,path);
 return !!category&&category!=='local-only'&&isPublicPolicyRoute(method,path);
}
