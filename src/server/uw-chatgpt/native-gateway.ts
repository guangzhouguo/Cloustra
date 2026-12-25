import type {PersonalModelGate} from '../brain-inference/personal-model-gate.js';
import {z} from 'zod';
import type {NativeAppCapabilities} from '../../shared/native-app-capabilities.js';
import {unavailableNativeCapabilities} from '../native-app-capabilities.js';
const id=z.string().min(1).max(150),prompt=z.string().min(1).max(180000);
const schemas={
 list_threads:z.object({limit:z.number().int().min(1).max(50)}).strict(),
 read_thread:z.object({threadId:id,cursor:z.string().optional(),turnLimit:z.number().int().min(1).max(10),includeOutputs:z.boolean(),maxOutputCharsPerItem:z.number().int().min(0).max(20000)}).strict(),
 send_message_to_thread:z.object({threadId:id,prompt}).strict(),
 create_thread:z.object({title:z.string().min(1).max(200),prompt,target:z.object({type:z.literal('chatgptWorkCloud')}).strict()}).strict(),
};
export type NativeTool=keyof typeof schemas;
export function nativeToolArguments(tool:string,args:unknown){const schema=schemas[tool as NativeTool];if(!schema)throw Error('不支持此原生操作。');return schema.parse(args);}
export interface NativeChatPort {
 capabilities(context:string,fresh?:boolean):Promise<NativeAppCapabilities>;
 call(context:string,tool:NativeTool,args:unknown):Promise<unknown>;
}
export class NativeChatGateway implements NativeChatPort {
 private cache=new Map<string,{at:number;value:NativeAppCapabilities}>();
 constructor(private bridge:{nativeAppTool?:(context:string,tool:NativeTool,args:unknown)=>Promise<unknown>;nativeAppCapabilities?:(context:string)=>Promise<NativeAppCapabilities>},private readonly personalGate?:PersonalModelGate){}
 async capabilities(context:string,fresh=false):Promise<NativeAppCapabilities>{
  const cached=this.cache.get(context);if(!fresh&&cached&&Date.now()-cached.at<5000)return cached.value;
  let value:NativeAppCapabilities;
  try{value=this.bridge.nativeAppCapabilities?await this.bridge.nativeAppCapabilities(context):unavailableNativeCapabilities('此主机版本尚未提供原生能力检测，请更新主机。');}
  catch{value=unavailableNativeCapabilities();}
  this.cache.delete(context);this.cache.set(context,{at:Date.now(),value});
  if(this.cache.size>32)this.cache.delete(this.cache.keys().next().value!);
  return value;
 }
 async call(context:string,tool:NativeTool,args:unknown):Promise<unknown>{
  let input:ReturnType<typeof nativeToolArguments>;
  try{input=nativeToolArguments(tool,args);}catch{throw Object.assign(Error('原生操作参数无效，本条消息未发送。'),{delivery:'not-sent',safeForDisplay:true});}
  if(!this.bridge.nativeAppTool)throw Object.assign(Error('此主机尚未提供原生 ChatGPT 连接。'),{delivery:'not-sent'});
  if(tool==='create_thread'||tool==='send_message_to_thread'){
   const capabilities=await this.capabilities(context,true);
   if(!(tool==='create_thread'?capabilities.canCreateWork:capabilities.canSend))throw Object.assign(Error(capabilities.reason||'主机尚未提供此原生操作。'),{delivery:'not-sent',safeForDisplay:true});
  }
  const invoke=()=>this.bridge.nativeAppTool!(context,tool,input);
  const personalWrite=tool==='create_thread'||tool==='send_message_to_thread';
  const raw=await (personalWrite&&this.personalGate?this.personalGate.run(invoke):invoke()) as {isError?:boolean;structuredContent?:unknown;content?:Array<{type:string;text?:string}>};
  if(raw.isError)throw Error('原生 ChatGPT 未确认此操作；请刷新会话状态。');
  if(raw.structuredContent)return raw.structuredContent;
  const text=raw.content?.find(item=>item.type==='text')?.text;
  if(!text)throw Error('原生 ChatGPT 返回内容暂不可读取。');
  try{return JSON.parse(text);}catch{throw Error('原生 ChatGPT 返回内容暂不可读取。');}
 }
}
