import type {DirectPrincipal} from '../direct-manager.js';
import type {RemoteCall,RemoteJsonResult} from '../../shared/remote/contracts.js';
import type {ChatGptWindowOwner} from '../../shared/chatgpt-browser.js';
import type {BrowserOwner} from '../../shared/chrome-browser.js';
export interface RemoteContext {publicSessionId?:string;fileOwner?:string;textAppends?:boolean;copilotPeer?: string;accessMode:'local'|'remote'|'public';principal?:DirectPrincipal;chatGptBrowserOwner?:Extract<ChatGptWindowOwner,{kind:'paired'}>;humanBrowserOwner?:Extract<BrowserOwner,{kind:'paired'}>;csrfToken:string;signal:AbortSignal;assertAuthorized():void}
/** Server-only. Authorized paths must be frozen by the transfer service before
 * resumption; expectedSha256 binds exact authorized output bytes (not a
 * logical source revision). Never serialize a source into a wire envelope. */
export type RemoteFileSource={name:string;mime:string;size:number;expectedSha256?:string;expectedFileVersion?:string;disposition?:'inline'|'attachment';sandbox?:boolean}&({bytes:Uint8Array;path?:never}|{path:string;bytes?:never});
/** httpHeaders are server-owned HTTP presentation only, excluded from wire JSON results. */
export type RemoteOutcome=({kind:'json';httpHeaders?:Record<string,string>}&RemoteJsonResult)|{kind:'file';status:number;file:RemoteFileSource;httpHeaders?:Record<string,string>};
export type RemoteHandler=(call:RemoteCall,context:RemoteContext)=>Promise<RemoteOutcome>;
export type RemoteHandlers=Record<string,RemoteHandler>;
export type ExecuteRemote=(call:RemoteCall,context:RemoteContext)=>Promise<RemoteOutcome>;
export const json=(body:unknown,status=200):RemoteOutcome=>({kind:'json',status,body});
/** Bytes/path staging is server-owned. The call contains only destination and
 * validated metadata; HTTP raw bodies and staged-transfer completion share it. */
export type FinalizeRemoteUpload=(call:RemoteCall,bytes:Uint8Array,context:RemoteContext)=>Promise<RemoteJsonResult>;

/** A server-owned completed staging source; never accepted in a wire call. */
export type FinalizeRemoteStagedUpload=(call:RemoteCall,source:RemoteFileSource,context:RemoteContext)=>Promise<RemoteJsonResult>;
