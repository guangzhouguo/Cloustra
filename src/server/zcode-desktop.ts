const messages={
 SETUP:'ZCode 未连接。',
 RESUME:'ZCode 无法恢复原会话，请检查该会话是否仍可用。',
 MODE:'请先在 ZCode 中切换到 Build 或 Plan 模式。',
 MODEL:'ZCode 暂无可用模型。',
 SETTINGS:'当前 ZCode 无法应用所选会话设置。',
 READ_ONLY:'无法确认 ZCode 的只读权限，消息未发送。',
 CONFIRM:'此操作需要在 ZCode 桌面版中确认。',
 DENIED:'请在功能状态中重新连接 ZCode。',
 PROJECT:'无法连接此文件夹对应的 ZCode 会话。',
 SESSION:'无法连接此文件夹对应的 ZCode 会话。',
 BUSY:'ZCode 正在处理，请稍后再试。',
 FAILED:'ZCode 没有接受这条消息。',
};
// Only fixed, localizable messages may enter the durable delivery journal.
const safeRefusals=new Set([...Object.values(messages),'会话正在处理，请稍后再试。','图片尚未准备好。','会话尚未连接 Agent。','会话与当前文件夹不匹配或已不可用。']);
export function zcodeRefusal(error:unknown){
 return error instanceof Error&&safeRefusals.has(error.message)?error.message:undefined;
}
export function desktopError(code:keyof typeof messages,unknown=false){
 return Object.assign(Error(unknown?'未确认发送结果，请刷新会话后核对。':messages[code]),{
  status:unknown?502:code==='SETUP'?503:409,code,delivery:unknown?'unknown':'not-sent'
 });
}

/** A transport must address the very same running owner as the desktop.
 * An independent app-server can resume the ID but cannot enforce its queue. */
export interface ZCodeOwner {
 available():boolean;
 recover?(binding:string,cwd:string,requestId:string):string|undefined;
 request(body:{op:'status'|'send'|'create'|'state'|'wait'|'open'|'stop';[key:string]:unknown},check?:()=>void):Promise<unknown>;
}
