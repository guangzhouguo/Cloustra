import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {CodexServerConnection,type ServerRpc} from '../agent-workbench/connection.js';
import {personalCodexServerExecutable} from '../agent-workbench/runtime.js';
import {phoneCodexEnvironment} from '../phone-codex.js';
import {sanitizeSponsoredModels} from '../sponsored-codex.js';

export type AstraPlan=(instructions:string,text:string,signal:AbortSignal,guard:()=>void)=>Promise<string>;
type Options={
  environment?:NodeJS.ProcessEnv;
  platform?:NodeJS.Platform;
  timeoutMs?:number;
  catalog?:typeof readCatalog;
  connect?:(options:ConstructorParameters<typeof CodexServerConnection>[0])=>ServerRpc;
};
const model='gpt-6.3-astra',effort='low';
const exec=promisify(execFile);
async function readCatalog(binary:string,cwd:string,env:NodeJS.ProcessEnv,signal:AbortSignal){
  const {stdout}=await exec(binary,['debug','models'],{
    cwd,env:{...env,CODEX_HOME:cwd},signal,timeout:10000,windowsHide:true,maxBuffer:8*1024*1024,
  });
  return JSON.parse(stdout) as {models:{slug:string;supported_reasoning_levels:{effort:string}[]}[]};
}
const config={
  model_reasoning_effort:effort,web_search:'disabled',project_doc_max_bytes:0,notify:[],
  'skills.include_instructions':false,'skills.bundled.enabled':false,history:{persistence:'none'},
  include_permissions_instructions:false,'agents.enabled':false,
  features:{shell_tool:false,unified_exec:false,apps:false,plugins:false,code_mode:false,code_mode_host:false,
    multi_agent:false,multi_agent_v2:false,hooks:false,memories:false,skip_host_skill_discovery:true,
    goals:false,view_image:false,image_generation:false,sleep_tool:false,tool_suggest:false,
    default_mode_request_user_input:false,defer_async_user_messaging:false,incremental_tools:false},
};

class AstraError extends Error {
  constructor(message:string,readonly status=503){super(message);}
}
const login=()=>new AstraError('请先在本机用 ChatGPT 账号登录 Codex，再使用 Astra 规划。');
const mismatch=()=>new AstraError('本机未能确认 GPT-6.3 Astra 低档，已停止本次规划。');
const timeout=()=>new AstraError('Astra 规划超时，请稍后重试。',504);
const tool=()=>new AstraError('Astra 行程规划仅支持文字，已拒绝工具调用并停止规划。');
function safeError(error:unknown){
  if(error instanceof AstraError)return error;
  // Never expose native error messages, which can contain prompts, paths or credentials.
  const message=error instanceof Error?error.message:'';
  if(/\b401\b|unauthorized|登录|refresh.token|not authenticated/i.test(message))return login();
  if(/\b429\b|usage.?limit|rate.?limit/i.test(message))return new AstraError('Astra 暂时达到使用限额，请稍后重试。',429);
  if(/超时|timed? ?out/i.test(message))return timeout();
  return new AstraError('Astra 规划未完成，请检查本机 Codex 连接及模型权限后重试。');
}

type Profile={model?:string;modelProvider?:string;reasoningEffort?:string;effort?:string};
type ThreadStart=Profile&{
  thread:Profile&{id:string;ephemeral:boolean};runtimeWorkspaceRoots:string[];instructionSources:string[];
  sandbox:{type:string;networkAccess:boolean};approvalPolicy:string;
};
type Turn=Profile&{id:string;status?:string;error?:{codexErrorInfo?:unknown}};
function verify(profile:Profile){
  if(profile.model!=null&&profile.model!==model||profile.modelProvider!=null&&profile.modelProvider!=='openai'||
    profile.reasoningEffort!=null&&profile.reasoningEffort!==effort||profile.effort!=null&&profile.effort!==effort)throw mismatch();
}

/** One fresh, text-only thread per request. No access to the desktop bridge or its conversations. */
export function createAstraPlanner(directory:string,executable:()=>string|null,{
  environment=process.env,platform=process.platform,timeoutMs=90000,catalog=readCatalog,connect=options=>new CodexServerConnection(options),
}:Options={}):AstraPlan{
  let busy=false;
  return async (instructions,text,signal,guard)=>{
    signal.throwIfAborted();guard();
    if(busy)throw new AstraError('Astra 正在规划另一条行程，请稍后再试。',409);
    busy=true;
    const stop=new AbortController(),until=AbortSignal.any([signal,stop.signal]);
    const timer=setTimeout(()=>stop.abort(timeout()),timeoutMs);
    let session:string|undefined,rpc:ServerRpc|undefined,unsubscribe:(()=>void)|undefined;
    let threadId='',turnId='',completed=false,disconnected=false;
    const check=()=>{
      until.throwIfAborted();
      try{guard();}catch(error){stop.abort(error);throw error;}
    };
    // An abort also interrupts initialization and a turn whose acknowledgement never arrives.
    let abort!:()=>void;
    const cancelled=new Promise<void>(resolve=>{abort=resolve;});
    until.addEventListener('abort',abort,{once:true});
    const wait=<T>(task:Promise<T>)=>Promise.race([task,cancelled.then(()=>{throw until.reason;})]);
    async function account(client:ServerRpc,refreshToken:boolean){
      check();
      const identity=await wait(client.request<{account?:{type:string}}>('account/read',{refreshToken}));
      if(identity.account?.type!=='chatgpt')throw login();
    }
    try{
      const binary=personalCodexServerExecutable(executable(),environment,platform);
      if(!binary)throw new AstraError('本机未找到 Codex，请安装并登录后再使用 Astra 规划。');
      const env:NodeJS.ProcessEnv={};
      for(const [key,value] of Object.entries(await wait(phoneCodexEnvironment(environment,platform)))){
        if(/^(PATH|PATHEXT|HOME|USERPROFILE|SystemRoot|WINDIR|APPDATA|LOCALAPPDATA|TMP|TEMP|TMPDIR|LANG|LC_ALL|CODEX_HOME|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR)$/i.test(key))env[key]=value;
      }
      check();
      await mkdir(directory,{recursive:true,mode:0o700});
      session=await mkdtemp(join(directory,'plan-'));
      const cwd=join(session,'work');
      await mkdir(cwd,{mode:0o700});
      check();
      // Feature switches alone still expose exec on some native Astra catalogs.
      // Read the installed binary's built-in model definition without credentials.
      const available=await wait(catalog(binary,session,env,until));
      const entry=available.models.find(m=>m.slug===model);
      if(!entry?.supported_reasoning_levels.some(v=>v.effort===effort))throw mismatch();
      const path=join(session,'models.json');
      const restricted=sanitizeSponsoredModels({models:[{...entry,input_modalities:['text']}]});
      await writeFile(path,JSON.stringify(restricted),{mode:0o600,flag:'wx'});
      check();
      const options={executable:()=>binary,env,timeoutMs:20000,maxFrameBytes:8*1024*1024};
      if(platform==='win32'){
        // Native Windows refresh replaces the canonical file before the worker acquires its auth reference.
        const client=connect({...options,env:{...env,CODEX_SQLITE_HOME:session}});
        try{await account(client,false);await account(client,true);}finally{client.close();}
        check();
      }
      // Windows maps this fixed home to a private directory on the login volume.
      // Keep its short-lived state in the request directory, not the desktop thread store.
      const home=join(platform==='win32'?directory:session,'codex-home');
      const worker=rpc=connect({...options,home,env:{...env,CODEX_SQLITE_HOME:session}});
      let answer='',finish!:()=>void;
      const done=new Promise<void>(resolve=>{finish=resolve;});
      function bind(id:unknown){
        if(typeof id!=='string'||!id||turnId&&id!==turnId)throw new AstraError('Astra 返回的规划会话不匹配，已停止。');
        turnId=id;
      }
      unsubscribe=worker.onEvent(({method,id,params})=>{
        try{
          if(method==='$disconnected'){disconnected=true;throw new AstraError('本机 Codex 连接已断开，请检查登录状态后重试。');}
          if(id!==undefined){worker.reject(id,'Text only');throw tool();}
          if(params.threadId&&threadId&&params.threadId!==threadId)return;
          if(method==='model/rerouted')throw mismatch();
          if(method==='error')throw safeError(Error(JSON.stringify(params.error)));
          if(!threadId||params.threadId!==threadId)return;
          if(method==='item/started'||method==='item/completed'){
            const item=params.item as {type:string;text?:string;phase?:string};
            if(!['reasoning','agentMessage','userMessage'].includes(item?.type))throw tool();
            if(params.turnId!=null)bind(params.turnId);
            if(method==='item/completed'&&item.type==='agentMessage'&&item.phase!=='commentary'&&typeof item.text==='string')answer=item.text;
          }
          if(method==='turn/started'||method==='turn/completed'){
            const turn=params.turn as Turn;
            bind(turn.id);verify(turn);
            if(method==='turn/completed'){
              completed=true;
              if(turn.status!=='completed'||turn.error)throw safeError(Error(JSON.stringify(turn.error?.codexErrorInfo)));
              finish();
            }
          }
        }catch(error){stop.abort(safeError(error));}
      });
      await account(worker,false);
      check();
      const start=await wait(worker.request<ThreadStart>('thread/start',{
        cwd,model,modelProvider:'openai',allowProviderModelFallback:false,ephemeral:true,runtimeWorkspaceRoots:[],
        environments:[],selectedCapabilityRoots:[],dynamicTools:[],sandbox:'read-only',approvalPolicy:'never',
        baseInstructions:instructions,config:{...config,model_catalog_json:path},
      }));
      verify(start);verify(start.thread);
      if(!start.thread.id||start.thread.ephemeral!==true||start.model!==model||start.modelProvider!=='openai'||
         (start.reasoningEffort??start.thread.reasoningEffort)!==effort)throw mismatch();
      if(start.approvalPolicy!=='never'||start.sandbox?.type!=='readOnly'||start.sandbox.networkAccess!==false||
         start.runtimeWorkspaceRoots?.length!==0||start.instructionSources?.length!==0)throw new AstraError('Astra 无法确认独立的只读环境，已停止规划。');
      threadId=start.thread.id;
      check();
      // Notifications may arrive before the turn/start reply. Require both, bound to the same turn.
      const ack=await wait(worker.request<Profile&{turn:Turn}>('turn/start',{
        threadId,model,effort,environments:[],input:[{type:'text',text}],
      }));
      bind(ack.turn.id);verify(ack);verify(ack.turn);
      await wait(done);
      check();
      if(!answer.trim()||answer.length>48000)throw new AstraError('Astra 没有返回可核对的路线，请重新规划。',422);
      return answer;
    }catch(error){
      until.throwIfAborted();
      throw safeError(error);
    }finally{
      clearTimeout(timer);until.removeEventListener('abort',abort);
      try{
        unsubscribe?.();
        if(rpc&&threadId&&turnId&&!completed&&!disconnected){
          await Promise.race([rpc.request('turn/interrupt',{threadId,turnId}),delay(250,undefined,{ref:false})]);
        }
      }catch{/* The private worker is also closed below if native interruption fails. */}
      try{rpc?.close();}catch{console.warn('未能确认 Astra 规划连接已关闭。');}
      if(session)await rm(session,{recursive:true,force:true,maxRetries:4,retryDelay:100}).catch(()=>console.warn('Astra 规划临时目录清理失败。'));
      busy=false;
    }
  };
}
