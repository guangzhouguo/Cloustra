import type {NativeAppCapabilities} from '../shared/native-app-capabilities.js';
const record=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
export const unavailableNativeCapabilities=(reason='主机原生 ChatGPT 接口暂不可用；草稿会保留。'):NativeAppCapabilities=>({canRead:false,canSend:false,canCreateWork:false,reason});
function knownRequired(value:unknown,allowed:string[]):boolean {
 return value===undefined||Array.isArray(value)&&value.every(key=>typeof key==='string'&&allowed.includes(key));
}
const annotations=['description','title','default','examples','deprecated'];
const keysAre=(schema:Record<string,unknown>,allowed:string[])=>Object.keys(schema).every(key=>annotations.includes(key)||allowed.includes(key));
type Field={type:'string'|'integer'|'boolean';min?:number;max?:number};
const text=(max=Infinity,min=1):Field=>({type:'string',min,max});
const integer=(min:number,max:number):Field=>({type:'integer',min,max});
function compatibleField(schema:unknown,field:Field):boolean {
 const property=record(schema),bounds=field.type==='string'?['minLength','maxLength']:field.type==='integer'?['minimum','maximum']:[];
 if(property.type!==field.type||!keysAre(property,['type',...bounds]))return false;
 if(!bounds.length)return true;
 const [minKey,maxKey]=bounds,minimum=property[minKey],maximum=property[maxKey];
 return (minimum===undefined||typeof minimum==='number'&&Number.isFinite(minimum)&&minimum<=field.min!)&&(maximum===undefined||typeof maximum==='number'&&Number.isFinite(maximum)&&maximum>=field.max!);
}
function objectContract(schema:unknown,fields:Record<string,Field>,provided=Object.keys(fields)):boolean {
 const root=record(schema),properties=record(root.properties);
 // This adapter understands the currently advertised object contracts. New
 // references/conditional contracts require an adapter update, not a write probe.
 if(root.type!=='object'||!knownRequired(root.required,provided)||!keysAre(root,['type','properties','required','additionalProperties','$schema']))return false;
 return Object.entries(fields).every(([key,field])=>compatibleField(properties[key],field));
}
function workTarget(schema:unknown):boolean {
 const root=record(schema),properties=record(root.properties),target=record(properties.target);
 if(!objectContract(root,{title:text(200),prompt:text(180000)},['title','prompt','target']))return false;
 if(target.anyOf!==undefined&&!keysAre(target,['anyOf']))return false;
 const branches=target.anyOf??[target];
 if(!Array.isArray(branches))return false;
 return branches.some(value=>{
  const branch=record(value),kind=record(record(branch.properties).type);
  return branch.type==='object'&&knownRequired(branch.required,['type'])&&keysAre(branch,['type','properties','required','additionalProperties'])&&kind.type==='string'&&keysAre(kind,['type','const','enum'])&&(kind.const!==undefined||kind.enum!==undefined)&&(kind.const===undefined||kind.const==='chatgptWorkCloud')&&(kind.enum===undefined||Array.isArray(kind.enum)&&kind.enum.includes('chatgptWorkCloud'));
 });
}
/** Only the named server's advertised tool schema counts as support. */
export function readNativeCapabilities(servers:unknown[]):NativeAppCapabilities {
 const candidates=servers.map(record).filter(server=>server.name==='codex_app');
 if(candidates.length!==1)return unavailableNativeCapabilities();
 const server=candidates[0];
 if(server.runtimeStatus!=='connected'||server.toolsError!=null)return unavailableNativeCapabilities();
 const tools=new Map<string,Record<string,unknown>>();
 for(const [key,value] of Object.entries(record(server.tools))){
  const tool=record(value),name=typeof tool.name==='string'?tool.name:key;
  if(tools.has(name))return unavailableNativeCapabilities();
  if(tool.inputSchema&&typeof tool.inputSchema==='object')tools.set(name,tool);
 }
 const canRead=objectContract(tools.get('list_threads')?.inputSchema,{limit:integer(1,50)})&&objectContract(tools.get('read_thread')?.inputSchema,{threadId:text(150),cursor:text(Infinity,0),turnLimit:integer(1,10),includeOutputs:{type:'boolean'},maxOutputCharsPerItem:integer(0,20000)},['threadId','turnLimit','includeOutputs','maxOutputCharsPerItem']);
 const canSend=canRead&&objectContract(tools.get('send_message_to_thread')?.inputSchema,{threadId:text(150),prompt:text(180000)});
 const canCreateWork=canSend&&workTarget(tools.get('create_thread')?.inputSchema);
 return {canRead,canSend,canCreateWork,reason:!canRead?'主机尚未提供原生会话读取接口。':!canSend?'当前只能读取原生历史；主机尚未提供发送接口。':!canCreateWork?'可以续聊已有原生会话；主机尚未提供新建 Work 接口。':''};
}
