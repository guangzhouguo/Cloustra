import type {RemoteContext} from './types.js';
import {domainBuilder,json} from './domain.js';
import {CHATGPT_BROWSER_CONTRACTS,chatGptOpenSchema,chatGptFrameSchema,chatGptInputSchema,chatGptCloseSchema,chatGptVerifyStartSchema,chatGptVerifyContinueSchema} from '../../shared/remote/chatgpt-browser.js';
import type {ChatGptWindowOwner} from '../../shared/chatgpt-browser.js';
import type {ChatGptBrowserService} from '../browser/chatgpt/service.js';
export function chatGptWindowOwner(context:RemoteContext):ChatGptWindowOwner{
 context.assertAuthorized();context.signal.throwIfAborted();
 if(context.accessMode==='local')return {kind:'local'};
 if(context.accessMode==='remote'&&context.chatGptBrowserOwner)return context.chatGptBrowserOwner;
 const p=context.accessMode==='public'?context.principal:undefined;if(!p)throw Object.assign(Error('登录窗口需要有效的设备配对。'),{status:403});
 return {kind:'paired',computerId:p.computerId,sessionId:p.sessionId,origin:p.origin};
}
export function createChatGptBrowserHandlers(service?:ChatGptBrowserService){
 const {handlers,register}=domainBuilder(CHATGPT_BROWSER_CONTRACTS),headers={'Cache-Control':'private, no-store'};
 for(const c of CHATGPT_BROWSER_CONTRACTS)register(c.method,c.path,async(call,context)=>{
  const owner=chatGptWindowOwner(context),guard=()=>{context.assertAuthorized();context.signal.throwIfAborted();};
  if(!service)return json({error:'此主机尚未提供云舱 ChatGPT 登录，请更新主机服务。'},503,headers);
  let body:unknown;
  switch(call.operation){
   case 'chatgptBrowser.status':body=await service.status(owner);break;
   case 'chatgptBrowser.verifyStart':{const input=chatGptVerifyStartSchema.parse(call.body);body=await service.verifyStart(owner,input.appSessionId,input.requestId,guard);break;}
   case 'chatgptBrowser.verifyContinue':{const input=chatGptVerifyContinueSchema.parse(call.body);body=await service.verifyContinue(owner,input.appSessionId,input.probeId,input.requestId,guard);break;}
   case 'chatgptBrowser.open':body=await service.open(owner,chatGptOpenSchema.parse(call.body).requestId,guard,()=>context.assertAuthorized());break;
   case 'chatgptBrowser.frame':{const input=chatGptFrameSchema.parse(call.body);body=await service.frame(owner,input.windowId,input.previousFrameId,guard);if(!body)return json(undefined,204,headers);break;}
   case 'chatgptBrowser.input':body=await service.input(owner,chatGptInputSchema.parse(call.body),guard);break;
   case 'chatgptBrowser.close':{const input=chatGptCloseSchema.parse(call.body);await service.closeWindow(owner,input.windowId,input.requestId,guard);return json(undefined,204,headers);}
  }
  guard();return json(body,200,headers);
 });
 return handlers;
}
