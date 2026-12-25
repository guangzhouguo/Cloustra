import {SYNC_BLOCK_BYTES,SYNC_PROTOCOL,syncSnapshotResponse,syncPreparedResponse,syncCommitResponse,type SyncBinding,type SyncSnapshot,type SyncPrepared,type SyncCommit,type SyncManifest} from '../shared/file-sync.js';

export class SyncPeerError extends Error {constructor(public status:number,message:string){super(message);}}
async function boundedBody(response:Response,limit:number){
 const reader=response.body?.getReader(),chunks:Uint8Array[]=[];let size=0;
 if(reader)try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit)throw Error('响应超出同步协议上限。');chunks.push(value);}}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 return Buffer.concat(chunks,size);
}
const jsonBody=async(response:Response,limit=16*1024*1024)=>JSON.parse((await boundedBody(response,limit)).toString('utf8'));
export interface SyncPeer {
 snapshot():Promise<SyncSnapshot>;
 changes?(after:number):Promise<{cursor:number;generation:number;mode:'backup'|'two-way';changed:boolean;snapshot?:SyncSnapshot}>;
 prepare(intent:SyncManifest):Promise<SyncPrepared&{result?:SyncCommit}>;
 write(uploadId:string,index:number,bytes:Uint8Array):Promise<unknown>;
 commit(uploadId:string,requestId:string):Promise<SyncCommit>;
 remove(fileId:string,baseRevision:number,requestId:string):Promise<{preserved:boolean;conflict:boolean}>;
 manifest(fileId:string,revision:number):Promise<{size:number;sha256:string;blockBytes:number;blocks:string[]}>;
 block(fileId:string,revision:number,index:number):Promise<Uint8Array>;
 ack(cursor:number,generation:number):Promise<unknown>;
}
export interface SyncCredentials {cookie:string;csrfToken:string}
export function syncHome(value:string){
 const url=new URL(value);
 if(url.username||url.password||url.search||url.hash||url.protocol!=='https:'&&!(url.protocol==='http:'&&['127.0.0.1','[::1]'].includes(url.hostname)))throw Error('同步主机需要 HTTPS 地址，本机回环地址可使用 HTTP。');
 if(!url.pathname.endsWith('/'))url.pathname+='/';return url;
}
/** Uses existing device pairing and CSRF; never forwards cookies on redirects. */
export class HttpSyncPeer implements SyncPeer {
 readonly home:URL;
 constructor(home:string,private credentials:SyncCredentials,readonly bindingId:string,private request:typeof fetch=fetch){this.home=syncHome(home);}
 private async call<T>(path:string,method='GET',body?:unknown,binary?:Uint8Array):Promise<T>{
  const response=await this.request(new URL('api/'+path,this.home),{method,redirect:'error',signal:AbortSignal.timeout(120000),headers:{Origin:this.home.origin,...(this.credentials.cookie.includes('__Host-cloustra-account=')?{'X-Cloustra-Account':'1'}:{}),...(this.credentials.cookie?{Cookie:this.credentials.cookie}:{}),...(method!=='GET'?{'X-Butler-Token':this.credentials.csrfToken,'Content-Type':binary?'application/octet-stream':'application/json'}:{})},...(method==='GET'?{}:{body:binary?Buffer.from(binary):JSON.stringify(body??{})})});
  if(!response.ok){let message='同步主机暂不可用。';try{const error=await jsonBody(response,8192);if(typeof error.error==='string')message=error.error.slice(0,200);}catch{}throw new SyncPeerError(response.status,message);}
  if(path.includes('/blocks/')&&method==='GET')return await boundedBody(response,SYNC_BLOCK_BYTES) as T;
  return await jsonBody(response) as T;
 }
 private path(suffix:string){return `files/sync/bindings/${this.bindingId}/${suffix}`;}
 async snapshot(){const result=await this.call<SyncSnapshot>(this.path('snapshot'));if(result.protocol!==SYNC_PROTOCOL||result.complete!==true||!Array.isArray(result.files)||result.files.length>10000)throw Error('主机同步协议不兼容，未应用任何删除。');return syncSnapshotResponse.parse(result);}
 async changes(after:number){const result=await this.call<{cursor:number;generation:number;mode:'backup'|'two-way';changed:boolean;snapshot?:SyncSnapshot}>(this.path('changes?after='+after));if(result.snapshot)result.snapshot=syncSnapshotResponse.parse(result.snapshot);return result;}
 prepare(intent:SyncManifest){return this.call<SyncPrepared&{result?:SyncCommit}>(this.path('uploads'),'POST',intent).then(value=>syncPreparedResponse.parse(value));}
 write(id:string,index:number,bytes:Uint8Array){return this.call(this.path(`uploads/${id}/blocks/${index}`),'PUT',undefined,bytes);}
 commit(id:string,requestId:string){return this.call<SyncCommit>(this.path(`uploads/${id}/commit`),'POST',{requestId}).then(value=>syncCommitResponse.parse(value));}
 remove(fileId:string,baseRevision:number,requestId:string){return this.call<{preserved:boolean;conflict:boolean}>(this.path('delete'),'POST',{requestId,fileId,baseRevision});}
 manifest(id:string,revision:number){return this.call<{size:number;sha256:string;blockBytes:number;blocks:string[]}>(this.path(`files/${id}/manifest?revision=${revision}`));}
 block(id:string,revision:number,index:number){return this.call<Uint8Array>(this.path(`files/${id}/blocks/${index}?revision=${revision}`));}
 rebind(requestId:string,deviceId:string,deviceSecret:string){return this.call<SyncBinding>(this.path('rebind'),'POST',{requestId,deviceId,deviceSecret});}
 ack(cursor:number,generation:number){return this.call(this.path('ack'),'POST',{cursor,generation});}
 static async connect(home:string,options:{invite?:string;password?:string;name:string;localToken?:string;cookie?:string},request:typeof fetch=fetch):Promise<SyncCredentials>{
  const base=syncHome(home);let cookie=options.cookie??'';
  if(options.invite||options.password){const response=await request(new URL('api/mobile/pair',base),{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{Origin:base.origin,'Content-Type':'application/json'},body:JSON.stringify({...options.invite?{invite:options.invite}:{password:options.password},deviceName:options.name})});
   if(!response.ok)throw new SyncPeerError(response.status,'设备配对失败，请核对原主机入口与邀请。');const values=response.headers.getSetCookie();cookie=values.map(value=>value.split(';')[0]).filter(value=>/^__Host-butler-(?:public|session)=/.test(value)).join('; ');if(!cookie)throw Error('主机没有返回设备授权。');
  }
  const response=await request(new URL('api/files/sync/session',base),{redirect:'error',signal:AbortSignal.timeout(15000),headers:{Origin:base.origin,...(cookie.includes('__Host-cloustra-account=')?{'X-Cloustra-Account':'1'}:{}),...cookie?{Cookie:cookie}:{}}});if(!response.ok)throw new SyncPeerError(response.status,'无法核对主机授权。');const bootstrap=await jsonBody(response,8192);
  if(typeof bootstrap.csrfToken!=='string'||!bootstrap.csrfToken)throw Error('主机未提供写操作认证。');return {cookie,csrfToken:bootstrap.csrfToken};
 }
 static async recover(home:string,credentials:SyncCredentials,input:{requestId:string;deviceId:string;deviceSecret:string}){const peer=new HttpSyncPeer(home,credentials,'');return peer.call<SyncBinding>('files/sync/recover','POST',input);}
 static async create(home:string,credentials:SyncCredentials,input:unknown,request:typeof fetch=fetch):Promise<SyncBinding>{const peer=new HttpSyncPeer(home,credentials,'',request);return peer.call<SyncBinding>('files/sync/bindings','POST',input);}
}
