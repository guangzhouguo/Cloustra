import {z} from 'zod';
import {agentBrowserCommandSchema as command} from '../../../shared/human-browser.js';
import {SessionToolError} from '../../session-mcp/service.js';
import type {HumanBrowserService} from './service.js';
const id=z.string().uuid(),token=z.string().regex(/^[a-f0-9]{64}$/),scope={taskId:id,taskToken:token};
const schemas={
 cloustra_browser_clients:z.object({}).strict(),
 cloustra_browser_open:z.object({requestId:id,label:z.string().min(1).max(160),url:z.string().url().max(8192),sessionId:id.optional(),clientId:id.optional()}).strict(),
 cloustra_browser_act:z.object({...scope,command}).strict(),
 cloustra_browser_request_human:z.object({...scope,requestId:id,reason:z.string().min(1).max(1000)}).strict(),
 cloustra_browser_status:z.object(scope).strict(),cloustra_browser_close:z.object(scope).strict(),
};
const descriptions:Record<keyof typeof schemas,string>={
 cloustra_browser_clients:'List connected native Cloustra clients. Select clientId when several exist. The client must remain open; no headless session migration or screen streaming.',
 cloustra_browser_open:'Open an authorized ordinary Cloustra browser tab. Pass the actual sessionId for a shortcut in that conversation. Keep the task handle private and reuse requestId on retry.',
 cloustra_browser_act:'Read or act on the original task tab. Only at the owner’s request, use {kind:"websiteLogin",sessionId,origin} with the original session and exact HTTPS origin (including non-default port, no path) to fill one previously authorized website login on the trusted local desktop. Control passes to the owner for review and submission. Never inspect credentials, submit a login, solve verification challenges or replay uncertain operations.',
 cloustra_browser_request_human:'Show a fresh prompt for this ordinary page in the original session. Reuse requestId on retry. The user opens it from there or from the page directory. This does not establish login status.',
 cloustra_browser_status:'Check if the tab is open at home or on another device. Availability does not imply that a website is signed in.',
 cloustra_browser_close:'Close the ordinary tab opened by this handle when authorized.',
};
export const humanBrowserTools=Object.entries(schemas).map(([name,schema])=>({name,description:descriptions[name as keyof typeof schemas],inputSchema:z.toJSONSchema(schema),annotations:{readOnlyHint:name.endsWith('_status'),destructiveHint:name.endsWith('_close'),idempotentHint:name!=='cloustra_browser_act',openWorldHint:true}}));
export function isHumanBrowserTool(name:string){return Object.hasOwn(schemas,name);}
export async function callHumanBrowserTool(service:HumanBrowserService,name:string,args:unknown,assertSession:(id:string)=>void=()=>{}){
 try{
  if(name==='cloustra_browser_clients'){schemas.cloustra_browser_clients.parse(args);return service.clients();}
  if(name==='cloustra_browser_open'){const input=schemas.cloustra_browser_open.parse(args);if(input.sessionId)assertSession(input.sessionId);return await service.open(input);}
  if(name==='cloustra_browser_act'){const input=schemas.cloustra_browser_act.parse(args);if(input.command.kind==='websiteLogin')assertSession(input.command.sessionId);return await service.agent(input.taskId,input.taskToken,input.command);}
  if(name==='cloustra_browser_request_human'){const input=schemas.cloustra_browser_request_human.parse(args);return await service.requestHuman(input.taskId,input.taskToken,input.requestId);}
  if(name==='cloustra_browser_status'){const input=schemas.cloustra_browser_status.parse(args);return service.status(input.taskId,input.taskToken);}
  if(name==='cloustra_browser_close'){const input=schemas.cloustra_browser_close.parse(args);return await service.closeTask(input.taskId,input.taskToken);}
  throw Error('Unknown tool');
 }catch(error){if(error instanceof SessionToolError)throw error;if(error instanceof Error&&'status'in error)throw new SessionToolError(error.message);throw new SessionToolError('任务网页操作未完成；不要重发未知结果的操作，请查询任务状态。');}
}
