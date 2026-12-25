import {isAntigravityModel} from '../shared/agent-connection.js';
import {execFile} from 'node:child_process';
import {accessSync,constants,lstatSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {selectLocalWorkspace} from './adapters/antigravity.js';

export type AgentApiCommand =
  | {op:'metadata';id:string}
  | {op:'send';id:string;text:string;model?:string}
  | {op:'new';text:string;title?:string;model?:string};

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const validId=(id:unknown):id is string=>typeof id==='string'&&uuid.test(id);
const failure=(uncertain=false)=>Object.assign(Error('Antigravity 未连接。'),{
  delivery:uncertain?'unknown':'not-sent',status:409
});

// The official App launches this worker and supplies agentapi's connection.
// Do not discover credentials, accept a caller's executable or run a shell shim.
function executable(){
  if(!process.env.ANTIGRAVITY_LS_ADDRESS)return;
  const mac='Antigravity.app/Contents/Resources/bin/language_server';
  const linux='antigravity/resources/bin/language_server';
  const candidates=process.platform==='darwin'?[join('/Applications',mac),join(homedir(),'Applications',mac)]:
    process.platform==='win32'?[join(homedir(),'AppData','Local','Programs','antigravity','resources','bin','language_server.exe')]:
    process.platform==='linux'?[join('/opt',linux),join('/usr/share',linux)]:[];
  for(const path of candidates){
    try{
      if(!isAbsolute(path))continue;
      const canonical=realpathSync.native(path);
      if(process.platform==='win32'?canonical.toLowerCase()!==path.toLowerCase():canonical!==path)continue;
      const file=lstatSync(path);
      if(!file.isFile()||process.platform!=='win32'&&(file.mode&0o022))continue;
      accessSync(path,constants.X_OK);
      return path;
    }catch{/* A missing or inaccessible desktop installation cannot be used. */}
  }
}

export function agentApiAvailable():boolean{return !!executable();}

function argumentsFor(command:AgentApiCommand):string[]{
  const keys=command?.op==='new'?['op','text','title','model']:command?.op==='send'?['op','id','text','model']:
    command?.op==='metadata'?['op','id']:undefined;
  if(!keys||Object.keys(command).some(key=>!keys.includes(key)))throw failure();
  if(command.op!=='new'&&!validId(command.id))throw failure();
  if(command.op==='metadata')return ['get-conversation-metadata',command.id];
  const {model,text}=command;
  if(model!==undefined&&!isAntigravityModel(model))throw failure();
  // The CLI does not document "--" as a separator. Never let text become a flag.
  if(typeof text!=='string'||!text.trim()||/^\s*-|\0/u.test(text)||Buffer.byteLength(text)>64_000||
    Buffer.from(text).toString()!==text)throw failure();
  const args=command.op==='new'?['new-conversation']:['send-message','--as-user'];
  if(model)args.push('--model='+model);
  if(command.op==='send')args.push(command.id);
  else if(command.title!==undefined){
    const {title}=command;
    if(typeof title!=='string'||!title.trim()||title.length>200||/[\x00-\x1f\x7f]/.test(title)||
      Buffer.from(title).toString()!==title)throw failure();
    args.push('--title='+title);
  }
  args.push(text);
  return args;
}

export async function runAgentApi(command:AgentApiCommand,expectedCwd?:string):Promise<{id:string;workspaceUri?:string}>{
  const args=argumentsFor(command);
  const binary=executable();
  if(!binary)throw failure();
  let started=false;
  try{
    const output=await new Promise<string>((resolve,reject)=>{
      const child=execFile(binary,['agentapi',...args],{
        shell:false,windowsHide:true,encoding:'utf8',timeout:12_000,killSignal:'SIGKILL',maxBuffer:256*1024
      },(error,stdout)=>error?reject(error):resolve(stdout));
      child.once('spawn',()=>{started=true;});
      child.stdin?.end();
    });
    const result=JSON.parse(output);
    if(!result?.response||result.error)throw failure();
    if(command.op==='metadata'){
      const metadata=result.response.conversationMetadata?.metadata;
      const uri=selectLocalWorkspace(metadata?.workspaceUris,expectedCwd)?.uri;
      if(!uri||metadata.conversationId!==undefined&&metadata.conversationId!==command.id)throw failure();
      return {id:command.id,workspaceUri:uri};
    }
    if(command.op==='new'){
      const id=result.response.newConversation?.conversationId;
      if(!validId(id))throw failure();
      return {id};
    }
    // An echo is not admission. The host must verify the next explicit user
    // step in this exact conversation before reporting delivery.
    const sent=result.response.sendMessage;
    if(sent?.recipientId!==command.id||sent.content!==undefined&&sent.content!==command.text)throw failure();
    return {id:command.id};
  }catch{
    // Child errors may include the prompt, command line and private stderr.
    throw failure(started&&command.op!=='metadata');
  }
}
