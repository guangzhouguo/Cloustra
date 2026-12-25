import {z} from 'zod';
import {SessionToolError} from '../session-mcp/service.js';

const operation=z.enum(['safe-storage','install-package']);
const uuid=z.string().uuid().refine(v=>/^[1-8]$/i.test(v[14]));
export const macStatusInput=z.strictObject({sessionId:uuid,requestId:uuid});
export const macRequestInput=macStatusInput.extend({operation});
const receipt=z.strictObject({
 requestId:uuid,operation,
 state:z.enum(['pending','denied','expired','unavailable','storage-ready','installer-opened','unconfirmed']),
});
type Binding={expiresAt:number;sessionId:string;projectId:string;operation:z.infer<typeof operation>};
export type MacRequestHost=(command:Record<string,unknown>)=>Promise<unknown>;

// The desktop owns the human decision. No Agent action can accept a request,
// supply a path or substitute another operation for an existing request ID.
export class MacRequests{
 private bindings=new Map<string,Binding>();
 constructor(private options:{callHost?:MacRequestHost;project:(sessionId:string)=>string|null;paused:()=>boolean}){}
 // This read-only check is never an approval. The desktop additionally
 // requires the original account, a native owner decision and a live deadline.
 live(input:unknown){
  const parsed=macRequestInput.safeParse(input);
  if(!parsed.success||this.options.paused())return false;
  const {requestId,sessionId,operation}=parsed.data,record=this.bindings.get(requestId);
  return !!record&&record.sessionId===sessionId&&record.operation===operation&&
   Date.now()<record.expiresAt&&this.options.project(sessionId)===record.projectId;
 }
 async call(name:'butler_mac_request'|'butler_mac_status',args:unknown){
  const input=name==='butler_mac_request'?macRequestInput.parse(args):macStatusInput.parse(args);
  const sessionId=input.sessionId.toLowerCase(),requestId=input.requestId.toLowerCase();
  const {callHost,project,paused}=this.options;
  if(process.platform!=='darwin'||!callHost)throw new SessionToolError('仅支持已连接的本机 Mac 云舱桌面。');
  const projectId=project(sessionId);
  if(!projectId||paused())throw new SessionToolError('会话未登记、已归档或本机已暂停代用。');
  // Retain used IDs for the service lifetime, matching the desktop limit.
  const previous=this.bindings.get(requestId);
  if(previous&&(previous.sessionId!==sessionId||previous.projectId!==projectId||
    ('operation' in input&&previous.operation!==input.operation)))throw new SessionToolError('原请求与当前会话或操作不匹配。');
  let binding=previous;
  if(!binding){
   if(!('operation' in input)||this.bindings.size>=4096)throw new SessionToolError('未找到有效请求或已达到请求上限。请在本机核对，不要重复提交。');
   binding={sessionId,projectId,expiresAt:Date.now()+120000,operation:operation.parse(input.operation)};
   // Reserve before dispatch. A lost response must not open another dialog.
   this.bindings.set(requestId,binding);
  }
  const command=previous?{type:'mac-auth-status',sessionId,requestId}:
    {type:'mac-auth-request',sessionId,requestId,operation:binding.operation};
  try{
   const reply=receipt.parse(await callHost(command));
   if(paused()||project(sessionId)!==projectId||reply.requestId!==requestId||reply.operation!==binding.operation||
     (reply.state==='installer-opened'&&reply.operation!=='install-package')||
     (reply.state==='storage-ready'&&reply.operation!=='safe-storage'))throw Error();
   return reply;
  }catch{
   throw new SessionToolError('Mac 操作结果未确认。请以原会话和请求编号查询状态，不要重新发起。');
  }
 }
}
