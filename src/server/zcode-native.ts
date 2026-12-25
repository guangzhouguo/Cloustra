import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {createReadStream,existsSync} from 'node:fs';
import {mkdir,mkdtemp,open,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import type {ZCodeAdapter} from './adapters/zcode.js';
import type {AgentConnection} from '../shared/agent-connection.js';
import type {TurnOptions} from './desktop-runtime.js';
import {sessionReference,sessionTurn,type SessionGuide} from './session-context.js';
import {desktopError} from './zcode-desktop.js';
import {imageMime} from './session-image-source.js';

const session=z.object({sessionId:z.string(),status:z.string(),workspace:z.object({workspacePath:z.string()})});
const snapshot=z.object({session,runtime:z.object({eventSeq:z.number().int().nonnegative()}),
  settings:z.object({mode:z.object({current:z.string()}),model:z.object({current:z.object({
    providerId:z.string().min(1),modelId:z.string().min(1),options:z.object({reasoningLevel:z.string().optional()}).nullish()
  }).nullish()})})});
const eventList=z.object({events:z.array(z.object({
  sessionId:z.string(),seq:z.number(),type:z.string(),payload:z.object({
    inputId:z.string().optional(),resultType:z.string().optional(),mode:z.unknown().optional(),planEnabled:z.unknown().optional()
  }).nullish()
}))});
const unavailable=()=>desktopError('SETUP');
const unknown=()=>desktopError('FAILED',true);

// Native V4 has an independent planning flag. Always give Plan the Build
// permission baseline, even when a previous desktop turn used full access.
const executionModes={
  plan:{mode:'build',planEnabled:true},ask:{mode:'build',planEnabled:false},
  autonomous:{mode:'guarded',planEnabled:false},full:{mode:'yolo',planEnabled:false}
} as const;

// V4 takes typed references to the same verified images as session/send.
async function imageRef(ref:string){
  const file=await open(ref,'r');
  try{
    const {size:bytes}=await file.stat();
    const {buffer,bytesRead}=await file.read(Buffer.alloc(12),0,12,0);
    const mime=imageMime(buffer.subarray(0,bytesRead));
    if(!mime)throw Error('图片尚未准备好。');
    return {ref,fileName:basename(ref),mime,bytes};
  }finally{await file.close();}
}

// session/create exposes the full catalog. session/read reports only the
// selected model. Never transport raw provider settings to the client.
const modelText=z.string().trim().min(1).max(512).regex(/^[^\x00-\x1f\x7f]+$/);
const level=z.string().max(64).regex(/^[a-zA-Z0-9_-]+$/);
const option=z.object({
  ref:z.object({providerId:modelText.refine(id=>!id.includes('/')),modelId:modelText}),
  label:modelText.optional(),providerLabel:modelText.optional(),disabledReason:z.string().nullish(),
  reasoning:z.object({levels:z.array(z.object({value:level})),defaultLevel:level.optional()}).nullish()
});
function catalog(result:unknown):AgentConnection['models']{
  const parsed=z.object({settings:z.object({model:z.object({available:z.array(z.unknown())})})}).safeParse(result);
  if(!parsed.success)return [];
  const models=new Map<string,AgentConnection['models'][number]>();
  for(const entry of parsed.data.settings.model.available){
    const row=option.safeParse(entry);
    if(!row.success||row.data.disabledReason)continue;
    const {ref,label,providerLabel,reasoning}=row.data;
    const id=ref.providerId+'/'+ref.modelId;
    if(id.length>512||models.has(id))continue;
    const levels=[...new Set(reasoning?.levels.map(item=>item.value))];
    const preferred=reasoning?.defaultLevel;
    models.set(id,{id,name:(label??ref.modelId)+' · '+(providerLabel??ref.providerId),
      ...(levels.length?{reasoningLevels:levels,defaultReasoningLevel:preferred&&levels.includes(preferred)?preferred:levels[0]}:{})});
  }
  return [...models.values()];
}

// Use the installed CLI's native database and provider resolution. Each turn
// gets private runtime settings, not the desktop's extensions or an inherited
// set of host credentials. The original workspace is the real working directory.
async function turnDirectory(home:string,cwd:string,id:string){
  // ZCode compares both instruction content and source path on resume. Keep
  // that path stable when possible, but never open a pre-existing directory.
  const key=createHash('sha256').update(JSON.stringify([home,cwd,id])).digest('hex').slice(0,32);
  let scratch=join(tmpdir(),'cloustra-zcode-'+key);
  try{await mkdir(scratch,{mode:0o700});}
  catch(error){
    if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
    scratch=await mkdtemp(join(tmpdir(),'cloustra-zcode-'));
  }
  return scratch;
}
async function start(cli:string,home:string,turn?:{cwd:string;id:string;guide?:SessionGuide}){
  const folder=turn?.cwd,guide=turn?.guide;
  const scratch=turn?await turnDirectory(home,turn.cwd,turn.id):await mkdtemp(join(tmpdir(),'cloustra-zcode-'));
  const cleanup=()=>rm(scratch,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
  try{
    // Discovery uses a private workspace and database, even with an older
    // CLI that persists a deferred session before the first input.
    const storage=join(scratch,'.zcode','cli'),cwd=folder??scratch;
    const db=join(folder?home:scratch,'.zcode','cli','db','db.sqlite');
    await mkdir(storage,{recursive:true});
    // ZCode reads its user instruction file alongside workspace rules.
    // HOME is a fresh per-process directory, removed when this child exits.
    if(guide?.delivery==='isolated-instructions'){
      await writeFile(join(scratch,'.zcode','AGENTS.md'),sessionReference(guide),{mode:0o600,flag:'wx'});
    }
    await writeFile(join(storage,'config.json'),JSON.stringify({
      features:{mcp:false,skill:false},plugins:{enabled:false},skills:{enabled:false},hooks:{enabled:false}
    }),{mode:0o600});
    const env:NodeJS.ProcessEnv={
      HOME:scratch,USERPROFILE:scratch,XDG_CONFIG_HOME:join(scratch,'.config'),ELECTRON_RUN_AS_NODE:'1',
      ZCODE_RUNTIME_ENV:'production',ZCODE_DATA_BASE_DIR:home,ZCODE_STORAGE_DIR:storage,
      ZCODE_SESSION_DB_PATH:db,ZCODE_SESSION_DB:db,ZCODE_LOG_DIR:join(scratch,'logs')
    };
    for(const key of ['PATH','LANG','TMPDIR','TEMP','TMP','SystemRoot','LOCALAPPDATA','APPDATA']){
      if(process.env[key])env[key]=process.env[key];
    }
    const config=join(dirname(cli),'../config/provider/zcode-builtin.json');
    if(existsSync(config)){
      env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE=config;
      env.ZCODE_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE=config;
    }
    const child=spawn(process.execPath,[cli,'app-server','--stdio','--cwd',cwd],{
      cwd,env,windowsHide:true,stdio:['pipe','pipe','ignore']
    });
    const lines=createInterface({input:child.stdout});
    const pending=new Map<number,(message?:{result?:unknown;error?:unknown})=>void>();
    let next=0,closed=false,failure='';
    const write=(value:unknown)=>child.stdin.write(JSON.stringify(value)+'\n');
    const close=()=>{
      if(closed)return;
      closed=true;
      for(const finish of pending.values())finish();
      lines.close();
      child.stdin.end();
      if(child.exitCode===null&&child.signalCode===null){
        const timer=setTimeout(()=>child.kill('SIGKILL'),2500);
        timer.unref();child.once('close',()=>clearTimeout(timer));
      }
    };
    child.once('close',()=>{close();void cleanup();});
    child.once('error',close);child.stdin.on('error',close);child.stdout.on('error',close);
    lines.once('close',close);
    lines.on('line',line=>{
      if(closed)return;
      let message;
      try{message=JSON.parse(line);}catch{return;}
      if(message?.id==null)return;
      if(!message.method){pending.get(message.id)?.(message);return;}
      const {id,method}=message;
      if(method==='session/requestRuntimePreferences'){
        write({id,result:{nativeSearchEnhancementsEnabled:false,askUserQuestionAutoResolutionEnabled:false}});
      }else if(method==='interaction/requestOfficialMcpAuthHeaders'){
        write({id,result:{}});
      }else{
        if(/permission|approval|userquestion|requestUserInput/i.test(method))failure='permission-required';
        if(/providerRuntimeHeaders|credentialCipher/i.test(method))failure='model-required';
        write({id,error:{code:-32601,message:'Interaction requires ZCode'}});
      }
    });
    const call=(method:string,params:unknown)=>new Promise<unknown>((resolve,reject)=>{
      if(closed)return reject(unavailable());
      const id=++next;
      const timer=setTimeout(close,20000);
      pending.set(id,message=>{
        clearTimeout(timer);pending.delete(id);
        if(!message||message.error){
          const reason=failure==='model-required'?'MODEL':failure==='permission-required'?'CONFIRM':
            message?.error&&method==='session/resume'?'RESUME':'SETUP';
          reject(desktopError(reason));
        }
        else resolve(message.result);
      });
      write({id,method,params});
    });
    return {cwd,call,close,failure:()=>failure};
  }catch{await cleanup();throw unavailable();}
}

// session/read does not expose the effective tool list or the plan flag.
// Gate both the read-only allowlist and V4 execution overrides on CLI builds
// verified with a local provider. Normal Build and Plan remain compatible.
async function verifiedNativeCli(cli:string){
  try{
    const hash=createHash('sha256');
    for await(const chunk of createReadStream(cli))hash.update(chunk);
    return hash.digest('hex')==='9241ffb15cec3daeea518936fe6ce9d64fb9963b51b9c6c9f006a3773eeb0f31'; // ZCode 4.2.1
  }catch{return false;}
}

type Server=Awaited<ReturnType<typeof start>>;
type Turn={cwd:string;inputId?:string;stop?:()=>Promise<void>};
// An accepted command is not proof that ZCode persisted the name. Check
// the exact native index record even if the desktop mirror is still stale.
async function confirmTitle(rpc:Server,id:string,cwd:string,title?:string){
  if(title){
    const commandId=randomUUID();
    const ack=await rpc.call('v4/command',{sessionId:id,workspace:{workspacePath:cwd,workspaceKey:cwd},
      clientId:'cloustra',commandId,issuedAt:Date.now(),type:'renameSession',payload:{title}});
    if(!z.object({status:z.literal('accepted'),commandId:z.literal(commandId).optional()}).safeParse(ack).success)return false;
  }
  const index=await rpc.call('v4/sessionsIndex/reconcile',{workspaceId:cwd,sessionIds:[id]});
  return z.object({sessions:z.tuple([z.object({sessionId:z.literal(id),exists:z.literal(true),
    deleted:z.literal(false),title:title?z.literal(title):z.string().optional()})])}).safeParse(index).success;
}

export class ZCodeNative {
  private readonly turns=new Map<string,Turn>();
  // Only a hint about which fresh process to start first. Never retain a
  // process, a tool permission, or the result of checking a CLI bundle.
  private readonly limitedHints=new Map<string,{cwd:string;cli:string;workspaceId?:string;until:number}>();
  constructor(private home:string,private locate:()=>string|undefined,private adapter:ZCodeAdapter,
    private verified=verifiedNativeCli){}
  async supportsModes(){
    const cli=this.locate();
    return !!cli&&await this.verified(cli);
  }
  private listing?:Promise<AgentConnection['models']>;
  private cached?:{cli:string;until:number;models:AgentConnection['models']};
  async models(){
    const cli=this.locate();
    if(!cli||!this.writable())return [];
    if(this.cached?.cli===cli&&this.cached.until>performance.now())return this.cached.models;
    return this.listing??=this.listModels(cli).finally(()=>{this.listing=undefined;});
  }
  private async listModels(cli:string){
    const rpc=await start(cli,this.home);
    try{
      const result=await rpc.call('session/create',{sessionId:'sess_'+randomUUID(),
        workspace:{workspacePath:rpc.cwd,workspaceKey:rpc.cwd},mcpServers:[],mode:'build',
        persistence:'deferred',titleGenerationEnabled:false,toolAllowlist:['Read']});
      const models=catalog(result);
      if(models.length)this.cached={cli,models,until:performance.now()+60_000};
      return models;
    }finally{rpc.close();}
  }
  writable(id?:string,cwd?:string,workspaceId?:string){
    if(!this.locate())return false;
    return id===undefined?this.adapter.desktopCatalogAvailable():
      !!cwd&&this.adapter.nativeBinding(id,cwd,workspaceId)==='existing';
  }
  recover(id:string,cwd:string,requestId:string){
    if(/^sess_[\da-f-]{36}$/i.test(id)&&this.writable(id,cwd,id.slice(5))&&this.adapter.hasInput(id,cwd,requestId))return id;
  }
  ownsTurn(id:string,cwd:string){
    const turn=this.turns.get(id);
    return !!turn?.stop&&turn.cwd===cwd;
  }
  activeInput(id:string,cwd:string){
    const turn=this.turns.get(id);
    return turn?.stop&&turn.cwd===cwd?turn.inputId:undefined;
  }
  async stop(id:string,cwd:string){
    const turn=this.turns.get(id);
    if(!turn?.stop||cwd!==turn.cwd)throw desktopError('BUSY');
    await turn.stop();
  }
  async rename(id:string,cwd:string,title:string,check:()=>void,workspaceId?:string){
    const cli=this.locate();
    if(!cli)throw unavailable();
    if(this.turns.has(id))throw desktopError('BUSY');
    if(!title.trim()||title.length>200||/[\x00-\x1f\x7f]/.test(title))throw desktopError('SESSION');
    const validate=()=>{
      check();
      if(this.adapter.nativeBinding(id,cwd,workspaceId)!=='existing')throw desktopError('SESSION');
    };
    const verify=(value:unknown)=>{
      const data=z.object({session}).safeParse(value);
      if(!data.success||data.data.session.sessionId!==id||data.data.session.workspace.workspacePath!==cwd)
        throw desktopError('SESSION');
      if(data.data.session.status!=='idle')throw desktopError('BUSY');
    };
    // Serialize with native sends, without exposing a stoppable task or
    // creating a replacement conversation if the desktop binding was lost.
    this.turns.set(id,{cwd});
    let rpc:Server|undefined;
    try{
      validate();
      rpc=await start(cli,this.home,{id,cwd});
      validate();
      verify(await rpc.call('session/resume',{sessionId:id,workspace:{workspacePath:cwd,workspaceKey:cwd},mcpServers:[]}));
      verify(await rpc.call('session/read',{sessionId:id}));
      validate();
      if(!await confirmTitle(rpc,id,cwd,title).catch(()=>false))
        throw Object.assign(Error('未确认 ZCode 原会话改名结果，请刷新后核对。'),{status:502,delivery:'unknown'});
      validate();
    }finally{rpc?.close();this.turns.delete(id);}
  }
  async send(id:string,cwd:string,text:string,check:()=>void,options:TurnOptions){
    const cli=this.locate();
    if(!cli)throw unavailable();
    if(this.turns.has(id))throw desktopError('BUSY');
    const turn:Turn={cwd};
    this.turns.set(id,turn);
    const creating=options.linked===false;
    const inputId=options.requestId??randomUUID(),base={sessionId:id},workspace={workspacePath:cwd,workspaceKey:cwd};
    const validate=()=>{
      check();
      if(this.adapter.nativeBinding(id,cwd,options.workspaceId)!==(creating?'new':'existing'))throw desktopError('SESSION');
      if(!creating&&this.adapter.hasInput(id,cwd,inputId)!==false)throw unknown();
    };
    let server:Server|undefined,dispatched=false;
    const release=()=>{server?.close();this.turns.delete(id);};
    try{
      validate();
      if(creating&&(!options.recoverable||!options.workspaceId||!options.requestId))throw desktopError('SESSION');
      // Mode is authoritative only after session/read. A cold session/list
      // can report Build even for a session saved in YOLO. Never inherit an
      // unattended mode by default or use setMode (it writes project settings).
      const guide=options.guide??sessionTurn('zcode',id,inputId,text,options.images).guide;
      const open=async(readOnly=false)=>{
        const rpc=server=await start(cli,this.home,{cwd,id,guide});
        validate();
        const result=await rpc.call(creating?'session/create':'session/resume',{
          ...base,workspace,mcpServers:[],...(creating?{mode:'build',persistence:'deferred',titleGenerationEnabled:false}:{}),
          ...(readOnly?{toolAllowlist:['Read']}:{})
        });
        const opened=z.object({session}).parse(result);
        const verify=(info:z.infer<typeof session>)=>{
          if(info.sessionId!==id||info.workspace.workspacePath!==cwd)throw desktopError('SESSION');
        };
        verify(opened.session);
        if(opened.session.status!=='idle')throw desktopError('BUSY');
        const read=async()=>{
          const state=snapshot.parse(await rpc.call('session/read',base));
          verify(state.session);
          return state;
        };
        const initial=await read();
        if(initial.session.status!=='idle')throw desktopError('BUSY');
        if(readOnly&&!await this.verified(cli))throw desktopError(forceReadOnly?'READ_ONLY':'MODE');
        return {rpc,read,initial,available:catalog(result)};
      };
      const selected=options.zcodeSettings;
      const access=selected?.access;
      const forceReadOnly=access==='read-only';
      const execution=access&&access!=='default'&&access!=='read-only'?executionModes[access]:undefined;
      if(execution&&!await this.verified(cli))throw desktopError('SETTINGS');
      const hint=this.limitedHints.get(id);
      this.limitedHints.delete(id);
      const hinted=!creating&&!execution&&hint?.cwd===cwd&&hint.cli===cli&&hint.workspaceId===options.workspaceId&&hint.until>performance.now();
      const startedLimited=(forceReadOnly||hinted)&&await this.verified(cli);
      if(forceReadOnly&&!startedLimited)throw desktopError('READ_ONLY');
      if(hinted||forceReadOnly||execution)validate();
      let connection=await open(startedLimited);
      if(execution&&!await this.verified(cli))throw desktopError('SETTINGS');
      const mode=connection.initial.settings.mode.current;
      const unattended=!creating&&['edit','guarded','yolo'].includes(mode);
      if(!unattended&&mode!=='build'&&(creating||mode!=='plan'))throw desktopError('MODE');
      const needsLimit=unattended&&!execution;
      if(!forceReadOnly&&needsLimit!==startedLimited){
        // Never change permissions in a running process. Build/Plan must also
        // get a normal fresh runtime when the user has switched modes.
        connection.rpc.close();
        // A matching hint that started normally already failed verification.
        // Normal modes may still run, but never retry trust for the same turn.
        if(needsLimit&&(hinted||!await this.verified(cli)))throw desktopError('MODE');
        validate();
        connection=await open(needsLimit);
        if(connection.initial.settings.mode.current!==mode)throw desktopError('BUSY');
      }
      // Only an explicit composer selection may change a resumed session.
      // A legacy model on a retry is still an assertion about its identity.
      const {rpc,read,available}=connection;
      let initial=connection.initial;
      const modelId=selected?.model??options.model;
      const level=selected?.model?selected.reasoningLevel:options.reasoningLevel;
      if(level&&(!modelId||!creating&&!selected?.model))throw desktopError('MODEL');
      if(modelId&&(creating||selected?.model)){
        const choice=available.find(item=>item.id===modelId);
        if(!choice||level&&!choice.reasoningLevels?.includes(level))throw desktopError('MODEL');
        const split=choice.id.indexOf('/');
        const expected=level??choice.defaultReasoningLevel;
        const model={providerId:choice.id.slice(0,split),modelId:choice.id.slice(split+1),
          ...(expected?{options:{reasoningLevel:expected}}:{})};
        const current=initial.settings.model.current;
        if(!current||current.providerId!==model.providerId||current.modelId!==model.modelId||
          expected&&current.options?.reasoningLevel!==expected){
          validate();
          await rpc.call('session/setModel',{...base,model,persistAsWorkspaceLastUsed:false})
            .catch(()=>{throw desktopError('MODEL');});
          initial=await read();
          if(initial.session.status!=='idle'||initial.settings.mode.current!==mode)throw desktopError('BUSY');
        }
        if(expected&&initial.settings.model.current?.options?.reasoningLevel!==expected)throw desktopError('MODEL');
      }
      const model=initial.settings.model.current;
      if(!model||modelId&&modelId!==model.providerId+'/'+model.modelId)throw desktopError('MODEL');
      const attachments=execution&&options.images?.length?await Promise.all(options.images.map(imageRef)):undefined;
      const command={...base,workspace,clientId:'cloustra'};
      // No fallback to creation on resume failure. Once the command is on
      // the wire, losing its acknowledgement must never trigger a resend.
      validate();
      dispatched=true;
      if(execution){
        // Only V4 accepts the execution settings with the input itself.
        // Leave delivery routing to the idle session. Forcing startNow can
        // interrupt a concurrent desktop turn. Never retry via session/send.
        const ack=await rpc.call('v4/command',{...command,commandId:inputId,issuedAt:Date.now(),type:'sendText',
          payload:{text,attachments,...execution}});
        if(!z.object({commandId:z.literal(inputId),status:z.literal('accepted'),
          result:z.object({type:z.literal('inputAccepted'),inputId:z.literal(inputId),delivery:z.literal('startNow')})
        }).safeParse(ack).success)throw unknown();
      }else{
        const ack=await rpc.call('session/send',{...base,content:text,inputId,
          attachments:options.images?.map(path=>({type:'image',path}))});
        if(!z.object({sessionId:z.literal(id),accepted:z.literal(true)}).safeParse(ack).success)throw unknown();
      }
      if(needsLimit){
        this.limitedHints.set(id,{cwd,cli,workspaceId:options.workspaceId,until:performance.now()+5*60_000});
        if(this.limitedHints.size>64)this.limitedHints.delete(this.limitedHints.keys().next().value!);
      }
      let interrupted=false,failure='';
      turn.inputId=inputId;
      turn.stop=async()=>{
        if(execution){
          const commandId=randomUUID();
          const ack=await rpc.call('v4/command',{...command,commandId,issuedAt:Date.now(),type:'stop',payload:{}});
          if(!z.object({commandId:z.literal(commandId),status:z.literal('accepted')}).safeParse(ack).success)throw unknown();
        }else await rpc.call('session/stop',base);
        interrupted=true;
      };
      const finished=(async()=>{
        try{
          for(;;){
            await delay(600);
            const live=await read();
            if(live.session.status==='running'||live.session.status==='busy')continue;
            if(interrupted){failure='interrupted';return false;}
            const events=eventList.parse(await rpc.call('session/events',{...base,afterSeq:initial.runtime.eventSeq})).events
              .filter(e=>e.sessionId===id&&e.seq>initial.runtime.eventSeq);
            const terminal=events.filter(e=>e.payload?.inputId===inputId&&e.type.startsWith('turn.')).at(-1);
            if(rpc.failure()){failure=rpc.failure();return false;}
            if(terminal?.type!=='turn.completed'||terminal.payload?.resultType!=='success'||live.session.status!=='idle'){
              failure=rpc.failure()||(terminal?'failed':'delivery_unknown');return false;
            }
            if(execution){
              // A changed mode is recorded before turn.started. ZCode does
              // not emit a change for an already matching execution state.
              const started=events.find(e=>e.type==='turn.started'&&e.payload?.inputId===inputId);
              const applied=events.filter(e=>e.type==='session.updated'&&e.payload?.mode!==undefined&&
                e.seq<(started??terminal).seq).at(-1)?.payload;
              if(applied?applied.mode!==execution.mode||applied.planEnabled!==execution.planEnabled:
                mode!==execution.mode||live.settings.mode.current!==execution.mode||creating&&execution.planEnabled){
                failure='delivery_unknown';return false;
              }
            }
            if(creating){
              // The first input can overwrite an early rename. Only rename
              // after the initial turn is stored, before checking the index.
              if(!await confirmTitle(rpc,id,cwd,options.title)){
                failure='delivery_unknown';return false;
              }
            }
            return true;
          }
        }catch{failure=rpc.failure()||'delivery_unknown';return false;}
        finally{release();}
      })();
      return {sessionId:id,finished,failure:()=>failure,pollProgress:true};
    }catch(error){
      release();
      if(dispatched)throw unknown();
      if(error instanceof Error&&'delivery' in error)throw error;
      throw Object.assign(error instanceof Error&&!(error instanceof z.ZodError)?error:unavailable(),{delivery:'not-sent'});
    }
  }
}
