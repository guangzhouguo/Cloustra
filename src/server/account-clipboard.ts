import {timingSafeEqual} from 'node:crypto';
import {join} from 'node:path';
import type {Request,Response} from 'express';
import {z} from 'zod';
import {BOARD_BYTES} from '../shared/clipboard.js';
import {boardScope,CLIPBOARD_JSON_LIMIT} from '../shared/remote/clipboard.js';
import type {RemoteCall} from '../shared/remote/contracts.js';
import {validateRemoteCall} from '../shared/remote/registry.js';
import {isPublicRequest} from './public-access.js';
import {createBoard} from './clipboard-board.js';
import {json,type DomainHandlers} from './remote/domain.js';
import type {RemoteContext,RemoteOutcome} from './remote/types.js';
import {sendRemoteOutcome} from './remote/http.js';
import {sessionOperationError} from './session-operations.js';

type Connector={origin:string;basePath?:string;secret:string};
type Options={
 dataDir:string;connector:()=>Connector|null;send?:typeof fetch;
 publicAccess?:{origin:string;basePath:string;accountIdentity:(id:string|undefined)=>{accountId:string}|null};
};
const fail=(message:string,status=503)=>Object.assign(Error(message),{status});
const stale=()=>fail('剪贴板主机已更换，请刷新后重试。',409);
const offline=()=>fail('暂时连不上账号剪贴板，请确认主机在线并已更新。');
const receipt=z.object({id:z.string().uuid(),hash:z.string().regex(/^[0-9a-f]{64}$/)}).strict();
const requestedScope=(call:RemoteCall)=>call.query.scope??(call.body as {scope?:string}|undefined)?.scope;
function check(c:RemoteContext){c.signal.throwIfAborted();c.assertAuthorized();}

/** Never use a replica on the selected computer. The hub derives the current
 * authority from the connector, and the caller can only narrow that authority. */
export function createAccountClipboard(o:Options){
 const standalone=createBoard(o.dataDir),stores=new Map<string,ReturnType<typeof createBoard>>();
 let lastLocalScope:string|undefined;
 async function execute(board:ReturnType<typeof createBoard>,c:RemoteContext,call:RemoteCall,data?:Buffer,hash?:string){
  check(c);
  if(hash!==undefined){
   const found=await board.lookup(call.query.requestId,hash);
   check(c);return json(found?.body??null);
  }
  if(!Object.hasOwn(board.handlers,call.operation))throw fail('剪贴板操作无效。',400);
  const result=await board.handlers[call.operation](call,c,data);
  if(!result)throw offline();
  return result;
 }
 async function onBrain(scope:string,c:RemoteContext,call:RemoteCall,data?:Buffer,hash?:string){
  if(call.operation!=='clipboard.board'&&requestedScope(call)!==scope)throw stale();
  const [family,generation]=boardScope.parse(scope).split('-');
  let board=stores.get(family);
  if(!board){board=createBoard(join(o.dataDir,'account-clipboards',family));stores.set(family,board);}
  const guard=await board.activate(Number(generation),c);
  const result=await execute(board,guard,call,data,hash);check(guard);
  return result;
 }
 async function route(call:RemoteCall,c:RemoteContext,data?:Buffer,hash?:string):Promise<RemoteOutcome>{
  check(c);
  const connector=o.connector(),expected=requestedScope(call),list=call.operation==='clipboard.board';
  const actor=c.accessMode==='public'?o.publicAccess?.accountIdentity(c.principal?.sessionId)?.accountId:undefined;
  if(!connector?.basePath){
   if(actor||o.publicAccess?.basePath||expected)throw offline();
   return execute(standalone,c,call,data,hash);
  }
  const identity=actor??(c.accessMode==='local'?undefined:'paired');
  if(new URL(connector.origin).protocol!=='https:'||!/^\/computers\/[0-9a-f-]{36}$/i.test(connector.basePath))throw offline();
  // Remember only a local-route hint. The hub rechecks it on every operation.
  const mode=list?'list':!expected||lastLocalScope===expected?'local':data?'upload':'call';
  const body=mode==='local'?'':data??JSON.stringify(hash?{id:call.query.requestId,hash}:call);
  const signal=AbortSignal.any([c.signal,AbortSignal.timeout(data||call.operation==='clipboard.boardFile'?120000:12000)]);
  const response=await (o.send??fetch)(connector.origin+connector.basePath+'/api/hub/clipboard',{
   method:'POST',redirect:'error',signal,headers:{Origin:connector.origin,Authorization:'Bearer '+connector.secret,
    'Content-Type':'application/octet-stream','X-Board-Mode':mode,...(expected?{'X-Board-Scope':expected}:{}),
    ...(identity?{'X-Board-Account':identity}:{}),...(data?{'X-Board-Request':call.query.requestId}:{})},body:body as BodyInit,
  }).catch(()=>{c.signal.throwIfAborted();throw offline();});
  const scope=response.headers.get('x-board-scope');
  try{
   check(c);
   if(response.status===204&&!actor&&!expected&&response.headers.get('x-board-standalone')==='1')return execute(standalone,c,call,data,hash);
   if(!response.ok||!boardScope.safeParse(scope).success||!scope){
    if(response.headers.get('x-board-reason')==='no-host')throw fail('请先在设备空间为账号选择主机。',409);
    if(response.status===409&&scope===expected)throw fail('这次发送的内容已变更，请重新发送。',409);
    if(response.status===409)throw stale();
    if(response.status===403){
     // A hub without this route may forward it to the host's public allowlist.
     // That denial says nothing about the user's login. Never fall back to a local board.
     const denied=await response.json().catch(()=>null);
     check(c);
     if(denied?.code==='PUBLIC_ROUTE_DENIED')throw fail('账号网关未提供共享剪贴板，请联系管理员更新网关。');
     if(identity==='paired'||denied?.error==='剪贴板账号已变更。')throw fail('请使用所属云舱账号登录后打开剪贴板。',403);
     throw fail('剪贴板连接未获授权，请检查主机的账号连接。',403);
    }
    if(response.status===404&&scope)throw fail('这条内容已移出剪贴板，请刷新。',404);
    if(response.status===400||response.status===413)throw fail('请检查附件格式与大小。',response.status);
    throw offline();
   }
   if(!list&&expected!==scope)throw stale();
   let result:RemoteOutcome;
   if(response.status===204){
    lastLocalScope=scope;
    result=await onBrain(scope,c,call,data,hash);
   }else{
    const file=call.operation==='clipboard.boardFile',size=Number(response.headers.get('content-length'));
    if(!response.headers.has('content-length')||!Number.isSafeInteger(size)||size<0||size>(file?BOARD_BYTES:256*1024))throw offline();
    const bytes=await response.arrayBuffer();check(c);
    if(bytes.byteLength!==size)throw offline();
    if(file){
     if(response.headers.get('content-type')!=='application/octet-stream')throw offline();
     const name=decodeURIComponent(response.headers.get('x-board-name')??'clipboard.bin');
     if(!name||name.length>255||/[/\\\x00-\x1f]/.test(name))throw offline();
     return {kind:'file',status:200,file:{bytes:new Uint8Array(bytes),name,size,mime:'application/octet-stream',disposition:'attachment',sandbox:true},httpHeaders:{'Cache-Control':'no-store'}};
    }
    result=json(JSON.parse(Buffer.from(bytes).toString('utf8')));
   }
   if(list&&result.kind==='json')return json({...result.body as object,scope},200,{'Cache-Control':'no-store'});
   return result;
  }finally{if(!response.bodyUsed)await response.body?.cancel().catch(()=>{});}
 }
 const handlers:DomainHandlers=Object.fromEntries(Object.keys(standalone.handlers).map(key=>[key,route]));
 async function lookup(call:RemoteCall,context:RemoteContext,hash:string){
  const result=await route(call,context,undefined,hash);
  return result.kind==='json'&&result.body?{status:result.status,body:result.body}:undefined;
 }
 // Internal, connector-only request. No browser headers or arbitrary operations
 // are forwarded. The stream is bounded before constructing a board payload.
 async function receive(req:Request,res:Response){
  try{
   const source=o.connector(),a=o.publicAccess,auth=Buffer.from(req.headers.authorization??''),expected=Buffer.from('Bearer '+(source?.secret??''));
   if(!isPublicRequest(req)||req.method!=='POST'||!a||!source||source.origin!==a.origin||source.basePath!==a.basePath||
    source.basePath!=='/computers/'+req.header('x-board-host')||req.headers.host!==new URL(a.origin).host||req.headers.origin!==a.origin||
    auth.length!==expected.length||!timingSafeEqual(auth,expected))throw fail('剪贴板连接器未授权。',403);
   const scope=boardScope.parse(req.header('x-board-scope')),mode=z.enum(['list','call','upload']).parse(req.header('x-board-mode'));
   res.setHeader('X-Board-Scope',scope);
   const abort=new AbortController();res.once('close',()=>abort.abort());
   const c:RemoteContext={accessMode:'public',csrfToken:'',signal:abort.signal,assertAuthorized(){
    const current=o.connector();if(current?.secret!==source.secret||current.basePath!==source.basePath||current.origin!==source.origin)throw fail('主机授权已失效。',403);
   }};
   const length=Number(req.headers['content-length']);
   if(!Number.isSafeInteger(length)||length<0||length>(mode==='upload'?BOARD_BYTES:CLIPBOARD_JSON_LIMIT+4096))throw fail('内容过大。',413);
   const raw=Buffer.allocUnsafe(length);let offset=0;
   for await(const chunk of req){offset+=chunk.length;if(offset>length)throw fail('请求过大。',413);raw.set(chunk,offset-chunk.length);}
   if(offset!==length)throw fail('内容不完整。',400);
   const value=mode==='upload'?undefined:JSON.parse(raw.toString('utf8'));
   const proof=mode==='call'&&value?.hash?receipt.parse(value):undefined;
   const call=validateRemoteCall(mode==='upload'||proof?{operation:'clipboard.boardUpload',params:{},query:{scope,requestId:proof?.id??req.header('x-board-request')}}:value);
   if((mode==='list')!==(call.operation==='clipboard.board')||!Object.hasOwn(handlers,call.operation))throw fail('剪贴板操作无效。',400);
   const outcome=await onBrain(scope,c,call,mode==='upload'?raw:undefined,proof?.hash);
   if(outcome.kind==='file')res.setHeader('X-Board-Name',encodeURIComponent(outcome.file.name));
   await sendRemoteOutcome(res,outcome);
  }catch(e){
   if(res.headersSent||res.destroyed){res.destroy();return;}
   const result=sessionOperationError(e);res.status(result.status).json(result.body);
  }
 }
 return {handlers,lookup,receive};
}
