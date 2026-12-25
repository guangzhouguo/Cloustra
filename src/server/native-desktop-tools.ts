import {nativeToolArguments,type NativeTool} from './uw-chatgpt/native-gateway.js';
import {readNativeCapabilities} from './native-app-capabilities.js';
import {object, SentRequestError, type CodexBridgeCore} from './codex-bridge-core.js';

// Expose only the product mode, never the general configuration through public RPC.
export async function readDesktopMode(bridge:Pick<CodexBridgeCore,'status'>,rpc:(method:string,params:unknown)=>Promise<unknown>):Promise<'work'|'codex'|null>{
    const status=await bridge.status();
    if(!status.canSend)throw new SentRequestError(status.reason,'not-sent');
    const result=object(await rpc('config/read',{includeLayers:false}));
    const mode=object(object(result.config).desktop).conversationDetailMode;
    return mode==='STEPS_COMMANDS'?'codex':mode==='STEPS_PROSE'?'work':null;
}

/** Only expose allowlisted native operations. */
export class NativeDesktopTools {
  constructor(
    private readonly bridge: Pick<CodexBridgeCore, 'status' | 'subscribeThread'>,
    private readonly rpc: (method:string,params:unknown)=>Promise<unknown>,
    private readonly assertInferenceAllowed: ()=>Promise<void>,
  ) {}

  async nativeDesktopMode():Promise<'work'|'codex'|null>{
    return readDesktopMode(this.bridge,this.rpc);
  }

  /** Fixed native app tool surface; never exposed as an arbitrary MCP proxy. */
  async nativeAppCapabilities(context:string){
    if(!context || context.length>150)throw new SentRequestError('原生调用上下文无效。','not-sent');
    await this.bridge.subscribeThread(context);
    const servers:unknown[]=[],seen=new Set<string>();let cursor:string|undefined;
    for(let page=0;page<5;page++){
      const result=object(await this.rpc('mcpServerStatus/list',{threadId:context,serverName:'codex_app',detail:'full',limit:50,...(cursor?{cursor}:{})}));
      if(!Array.isArray(result.data))throw new SentRequestError('原生工具目录尚未确认。','not-sent');
      servers.push(...result.data);
      if(result.nextCursor==null)return readNativeCapabilities(servers);
      if(typeof result.nextCursor!=='string'||!result.nextCursor||seen.has(result.nextCursor))break;
      cursor=result.nextCursor;seen.add(cursor);
    }
    throw new SentRequestError('原生工具目录不完整。','not-sent');
  }

  async nativeAppTool(context:string,tool:NativeTool,args:unknown):Promise<unknown>{
    if(tool!=='list_threads'&&tool!=='read_thread')await this.assertInferenceAllowed();
    const input=nativeToolArguments(tool,args);
    if(!context || context.length>150)throw new SentRequestError('原生调用上下文无效。','not-sent');
    await this.bridge.subscribeThread(context);
    return this.rpc('mcpServer/tool/call',{threadId:context,server:'codex_app',tool,arguments:input});
  }
}
