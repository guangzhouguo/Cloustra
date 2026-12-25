import {homedir} from 'node:os';
import {basename} from 'node:path';
import type {AppOptions} from '../app.js';
import {listHostFiles,previewHostFile,readHostFile} from '../host-files.js';
import {hostFilesQuery,hostPreviewQuery,hostDownloadQuery,desktopModeBody,chatApiKeyBody,chatSettingsBody,nativeSelectionBody,chatMessageBody} from '../../shared/remote/extensions.js';
import {json,type RemoteHandlers,type RemoteHandler} from './types.js';

const fail=(message:string,status=503):never=>{throw Object.assign(Error(message),{status});};
export function createExtensionHandlers(options:AppOptions):RemoteHandlers {
 const home=options.hostFilesHome??homedir();
 const host=(handler:RemoteHandler):RemoteHandler=>async(call,context)=>{
  try{return await handler(call,context);}catch(error){
   const code=(error as NodeJS.ErrnoException).code;
   if(code==='EACCES'||code==='EPERM')return json({error:'主机暂时没有读取此位置的权限，请在主机上检查文件夹访问权限。'},403);
   if(code==='ENOENT'||code==='ENOTDIR')return json({error:'文件或文件夹已不存在，请刷新目录。'},404);
   throw error;
  }
 };
 const desktop=()=>options.gptDesktopMode??fail('请更新主机云舱以同步桌面模式。');
 const chat=()=>options.uwChatGpt??fail('当前主机尚未启用 UW ChatGPT，请更新主机服务。');
 const provider=()=>{if(chat().select)fail('此讨论使用主机已登录的原生 ChatGPT，无需独立 API 配置。',410);return options.chatGptProvider??fail('连接暂不可用。');};
 const discussion=(handler:RemoteHandler):RemoteHandler=>async(call,context)=>{
  try{return await handler(call,context);}catch(error){
   if(error instanceof Error&&'safeForDisplay' in error&&error.safeForDisplay===true)return json({error:error.message},'status' in error&&typeof error.status==='number'?error.status:409);
   throw error;
  }
 };
 return {
  'host.capabilities':async()=>json(await (options.hostCapabilities??fail('本机检测尚未就绪。')).report()),
  'host.files':host(async({query})=>{const value=hostFilesQuery.parse(query);return json(await listHostFiles(home,value.path,value.search,value.offset));}),
  'host.preview':host(async({query})=>json(await previewHostFile(home,hostPreviewQuery.parse(query).path))),
  'host.download':host(async({query})=>{
   const value=hostDownloadQuery.parse(query),file=await readHostFile(home,value.path,'download',value.revision);
   return {kind:'file',status:200,file:{name:basename(file.target),mime:'application/octet-stream',size:file.bytes.length,bytes:Uint8Array.from(file.bytes),disposition:'attachment',sandbox:true},httpHeaders:{'Content-Security-Policy':"sandbox; default-src 'none'",'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(basename(file.target)).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))}`}};
  }),
  'codex.desktopMode':async()=>json(await desktop().read()),
  'codex.updateDesktopMode':async({body})=>json(await desktop().update(desktopModeBody.parse(body))),
  'chatgpt.connection':async()=>json(await provider().status()),
  'chatgpt.configureApiKey':async({body})=>json(await provider().configureApiKey(chatApiKeyBody.parse(body))),
  'chatgpt.settings':async({body})=>json(await provider().updateSettings(chatSettingsBody.parse(body))),
  'chatgpt.signIn':async()=>json(await provider().beginSignIn()),
  'chatgpt.disconnect':async()=>{const service=provider();await service.disconnect();return json(await service.status());},
  'chatgpt.session':discussion(async({params})=>{const service=chat();return json(await (service.watch?service.watch(params.id):service.get(params.id)));}),
  'chatgpt.selectNative':discussion(async({params,body})=>{const service=chat();if(!service.select)fail('此主机版本尚未接通原生会话。');return json(await service.select!(params.id,nativeSelectionBody.parse(body)));}),
  'chatgpt.send':discussion(async({params,body})=>json(await chat().send(params.id,chatMessageBody.parse(body)),202)),
  'chatgpt.stop':discussion(async({params})=>json(await chat().stop(params.id,params.requestId))),
 };
}
