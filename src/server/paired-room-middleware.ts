import express from 'express';
import {createHash,timingSafeEqual} from 'node:crypto';
import {isPublicRequest,PAIRED_ROOM_SESSION_COOKIE,type PublicAccess,type PublicSession} from './public-access.js';
import {createPairedRoomPolicy,pairedRoomBodyKind,type PairedRoomScope} from './paired-room-policy.js';

const denied=()=>Object.assign(Error('此连接仅能访问当前授权的协作房间。'),{status:403,code:'PAIRED_ROOM_DENIED'});
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const equal=(a:string|undefined,b:string)=>typeof a==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
export const hasPairedRoomCookie=(cookie:string|undefined)=>!!cookie?.split(';').some(part=>part.trim().split('=',1)[0]===PAIRED_ROOM_SESSION_COOKIE);

/** Receipt ownership includes the authorization generation. Regranting a stable
 * room principal must not revive old in-flight work or private result handles. */
export const pairedRoomReceiptOwner=(session:PublicSession)=>`paired-room:${session.id}:${digest(session.csrfToken)}`;
export function activePairedRoomReceiptOwner(access:PublicAccess|undefined,id:string):boolean {
 const match=/^paired-room:([a-f0-9-]{36}):([a-f0-9]{64})$/.exec(id);if(!match)return false;
 const session=access?.getActivePairedRoomSession(match[1]);return !!session&&equal(match[2],digest(session.csrfToken));
}
export interface PairedRoomRequestAuthority {assertAuthorized():void;receiptOwner:string}
export function pairedRoomAuthority(res:express.Response):PairedRoomRequestAuthority|undefined {return res.locals.pairedRoomAuthority;}

// Public build artifacts only. Never permit arbitrary HTML navigation, uploads,
// user files, source files or the SPA fallback as a capability route.
function asset(path:string,method:string){
 if(!['GET','HEAD'].includes(method)||/[\\%?#\x00-\x20\x7f]/.test(path)||path.split('/').some(p=>p==='.'||p==='..'))return false;
 const canonical=path.replace(/^\/_developer-preview(?:\/r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95})?(?=\/)/,'');
 return canonical==='/office.html'||/^\/(?:assets|tools)\/[A-Za-z0-9_./-]+\.(?:js|mjs|css|woff2?|ttf|wasm|svg|png|jpe?g|gif|webp|ico|html)$/.test(canonical);
}

/** Mount immediately after connection classification, BEFORE independently
 * authenticated callbacks, guests and ordinary pairing. No scoped cookie may
 * fall through to another authentication mechanism, even when it is invalid. */
export function pairedRoomMiddleware(options:{publicAccess?:PublicAccess;scope:()=>PairedRoomScope|null;assertAttachment:(id:string,threadId:string)=>Promise<void>;sessionImageOwner?:(id:string)=>string|null}):express.RequestHandler {
 return async(req,res,next)=>{
  if(!hasPairedRoomCookie(req.headers.cookie))return next();
  try{
   const access=options.publicAccess,session=access?.getPairedRoomSession(req.headers.cookie);
   if(!isPublicRequest(req)||res.locals.accessMode!=='public'||!session||access?.basePath!=='/computers/'+session.pairedRoom.targetHostId||!options.scope())throw denied();
   const method=req.method,path=req.path,query={...req.query};
   if(!['GET','HEAD'].includes(method)&&!equal(req.header('X-Butler-Token'),session.csrfToken))throw denied();
   const staticAsset=asset(path,method),mobileAccess=path==='/api/mobile/access'&&['GET','HEAD'].includes(method)&&Object.keys(query).length===0;
   if(!staticAsset&&!mobileAccess){
    const body=pairedRoomBodyKind(method,path);
    if(body.kind==='binary'&&req.header('X-File-Name')!==undefined)query.name=decodeURIComponent(req.header('X-File-Name')!);
    if(body.kind!=='binary'&&!['GET','HEAD'].includes(method)){
     if(!req.is('application/json'))throw denied();
     await new Promise<void>((resolve,reject)=>express.json({limit:Math.min(body.limit,512*1024),inflate:false})(req,res,error=>error?reject(error):resolve()));
    }
   }
   // Capture immutable input once; downstream route transforms cannot widen it.
   const body=structuredClone(req.body),attachments=new Map<string,string>();
   const supplied=body&&typeof body==='object'?[...(Array.isArray(body.attachmentIds)?body.attachmentIds:[]),...(Array.isArray(body.imageIds)?body.imageIds:[])]:[];
   if(supplied.length){
    // Only reviewed contracts contain these fields; validate shape/scope first,
    // with hypothetical bindings, before doing any attachment I/O.
    const target=/^\/api\/(?:apps\/codex|codex-server)\/sessions\/([a-f0-9-]{36})\//.exec(path)?.[1]??/^\/api\/uw\/codex\/sessions\/([a-f0-9-]{36})(?:\/|$)/.exec(path)?.[1];
    if(!target||supplied.some(id=>typeof id!=='string'))throw denied();
    const provisional=new Map(supplied.map((id:string)=>[id,target]));
    createPairedRoomPolicy({...options.scope()!,attachmentThreadIds:provisional}).authorize({method,path,query,body});
    for(const id of new Set<string>(supplied)){await options.assertAttachment(id,target);attachments.set(id,target);}
   }
   const current=()=>{
    const live=access!.getActivePairedRoomSession(session.id,session.csrfToken),scope=options.scope();
    if(!live||!scope||live.pairedRoom.targetHostId!==session.pairedRoom.targetHostId)throw denied();
    if(staticAsset||mobileAccess)return null;
    const imageId=/^\/api\/session-images\/([A-Za-z0-9_-]{43})$/.exec(path)?.[1],imageOwner=imageId?options.sessionImageOwner?.(imageId):null;
    const policy=createPairedRoomPolicy({...scope,attachmentThreadIds:attachments,sessionImageThreadIds:imageId&&imageOwner?new Map([[imageId,imageOwner]]):undefined});return {policy,decision:policy.authorize({method,path,query,body})};
   };
   current();res.locals.publicSession=session;
   res.locals.pairedRoomAuthority={assertAuthorized:()=>{current();},receiptOwner:pairedRoomReceiptOwner(session)} satisfies PairedRoomRequestAuthority;
   // All output paths, including sendFile/pipeline and 204, cross this fence.
   // Recheck every chunk so a revoked long download is stopped promptly.
   let failed=false;
   const json=res.json,write=res.write,end=res.end,writeHead=res.writeHead;
   const reject=()=>{
    failed=true;
    if(res.headersSent){res.destroy();return;}
    for(const name of ['Content-Length','Content-Disposition','Content-Encoding','ETag','Last-Modified','Set-Cookie'])res.removeHeader(name);
    res.status(403);json.call(res,{error:'协作房间授权已失效，请重新打开设备。',code:'PAIRED_ROOM_DENIED'});
   };
   res.json=function(value){
    if(failed)return json.call(this,value);
    try{const fresh=current();return json.call(this,this.statusCode<400&&fresh?fresh.policy.filterResponse(fresh.decision,value):value);}catch{return reject(),this;}
   };
   res.writeHead=function(this:express.Response,...args:Parameters<typeof writeHead>){if(!failed)try{current();}catch{return reject(),this;}return writeHead.apply(this,args);} as typeof res.writeHead;
   res.write=function(this:express.Response,...args:Parameters<typeof write>){if(!failed)try{current();}catch{return reject(),false;}return write.apply(this,args);} as typeof res.write;
   res.end=function(this:express.Response,...args:Parameters<typeof end>){if(!failed)try{current();}catch{return reject(),this;}return end.apply(this,args);} as typeof res.end;
   if(mobileAccess)return void res.json({mode:'public',paired:true,enabled:true,scope:'collaboration-rooms'});
   next();
  }catch(error){
   const status=typeof error==='object'&&error!==null&&'status' in error&&error.status===413?413:403;
   res.status(status).json({error:status===413?'请求内容超过限制。':'此连接仅能访问当前授权的协作房间。',code:'PAIRED_ROOM_DENIED'});
  }
 };
}
