import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {mkdir,readFile,writeFile,readdir,lstat,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import type {DirectPrincipal} from './direct-manager.js';
import type {UwDocuments} from './uw/documents.js';
import {atomicHistoryJson,historyJson} from './uw/document-history.js';
import {createPrivateDirectory} from './orchestration/private-storage.js';
import {allowsRelay,validRelayOrigin,assertDownload,boundedBody,failure,maxOfficeBytes,resultUrl,sha,sign,signedCallback,type OnlyOfficeConfig} from './onlyoffice-protocol.js';
export {loadOnlyOfficeConfig,type OnlyOfficeConfig} from './onlyoffice-protocol.js';

type Store=Pick<UwDocuments,'assertThreadAccess'|'get'|'downloadNative'|'saveEditedOfficeFile'>&{history(threadId:string,id:string):Promise<unknown>};
interface Options{
  directory:string;
  config:()=>OnlyOfficeConfig|undefined;
  store:(threadId:string,principal:DirectPrincipal)=>Store;
  assertAccess:(principal:DirectPrincipal)=>void|Promise<void>;
  request?:typeof fetch;
}
const ttl=48*60*60*1000;
const uuid=z.string().uuid();
const openSchema=z.object({threadId:uuid,documentId:uuid,requestId:uuid,revision:z.number().int().nonnegative().optional(),relayOrigin:z.string().max(200).refine(validRelayOrigin).optional()}).strict();
type OpenRequest=z.infer<typeof openSchema>;
type State='editing'|'saved'|'closed'|'conflict'|'error';
interface Pending{
  event:string;digest:string;requestId:string;baseRevision:number;final:boolean;
}
interface Session{
  id:string;owner:DirectPrincipal;created:number;cap:string;binding:string;relayOrigin?:string;
  threadId:string;documentId:string;name:string;format:'docx'|'xlsx';sourceRevision:number;revision:number;
  state:State;finalStatus?:2|4;message?:string;
  lastDigest:string;pending?:Pending;recoveryDigest?:string;receipts:{event:string;digest:string}[];
}
const identity=(value:DirectPrincipal)=>JSON.stringify([value.computerId,value.sessionId,value.origin,value.preview]);
const binding=(config:OnlyOfficeConfig)=>sha(JSON.stringify([config.publicUrl,config.internalUrl??config.publicUrl,config.callbackBaseUrl,config.jwtSecret]));
function idFor(owner:DirectPrincipal,requestId:string){
  const bytes=createHash('sha256').update(JSON.stringify([identity(owner),requestId])).digest().subarray(0,16);
  bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
  const hex=bytes.toString('hex');return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
const maskMissing=(err:unknown)=>{if((err as NodeJS.ErrnoException).code==='ENOENT')throw failure(404,'编辑会话不存在或已经失效。');throw err;};

export class OnlyOfficeService{
  private locks=new Map<string,Promise<void>>();
  private health?:{origin:string;expires:number;value:Promise<boolean>};
  private sweepAt=0;
  constructor(private readonly options:Options){}
  private folder(id:string){return join(this.options.directory,uuid.parse(id));}
  private record(session:Session){return atomicHistoryJson(join(this.folder(session.id),'session.json'),session);}
  private async read(id:string):Promise<Session>{
    const session=await historyJson(join(this.folder(id),'session.json')).catch(maskMissing) as Session;
    if(session.id!==id||session.created+ttl<Date.now())throw failure(410,'编辑会话已过期，请重新打开文件。');
    return session;
  }
  private requireConfig(){
    const config=this.options.config();
    if(!config)throw failure(503,'主机尚未配置 ONLYOFFICE Docs。');
    return config;
  }
  private async serial<T>(id:string,fn:()=>Promise<T>){
    const previous=this.locks.get(id)??Promise.resolve();
    const job=previous.then(fn);
    const tail=job.then(()=>{},()=>{});
    this.locks.set(id,tail);
    try{return await job;}finally{if(this.locks.get(id)===tail)this.locks.delete(id);}
  }
  private async checkHealth(config:OnlyOfficeConfig){
    const origin=config.internalUrl??config.publicUrl;
    if(this.health?.origin===origin&&this.health.expires>Date.now())return this.health.value;
    const request=this.options.request??fetch;
    const value=request(origin+'/healthcheck',{redirect:'error',signal:AbortSignal.timeout(3500)})
      .then(response=>boundedBody(response,64)).then(bytes=>bytes.toString().trim()==='true').catch(()=>false);
    this.health={origin,value,expires:Date.now()+10000};
    return value;
  }
  async availability(){
    let config;
    try{config=this.options.config();}catch{return {configured:false,available:false,message:'ONLYOFFICE 主机配置无效，请检查服务地址、密钥和文件权限。'};}
    if(!config)return {configured:false,available:false,message:'请在主机上配置 ONLYOFFICE Docs 后再打开。'};
    const available=await this.checkHealth(config);
    return {configured:true,available,...(!available?{message:'无法连接 ONLYOFFICE Docs，请检查编辑服务是否在线。'}:{})};
  }
  private async checkMember(session:Pick<Session,'owner'|'threadId'|'documentId'>){
    const {owner,threadId,documentId}=session;
    await this.options.assertAccess(owner);
    const store=this.options.store(threadId,owner);
    await store.assertThreadAccess(threadId);
    await store.history(threadId,documentId); // requires current M membership and source ownership
    await this.options.assertAccess(owner);
    return store;
  }
  private async cleanup(){
    const root=this.options.directory;
    try{createPrivateDirectory(root);}catch{throw failure(503,'编辑会话存储目录需要当前用户的私有权限。');}
    if(this.sweepAt>Date.now())return;
    this.sweepAt=Date.now()+600000;
    const entries=await readdir(root,{withFileTypes:true});
    for(const entry of entries){
      if(!entry.isDirectory()||!(uuid.safeParse(entry.name).success||entry.name.startsWith('.opening-')))continue;
      if(this.locks.has(entry.name))continue;
      const path=join(root,entry.name);
      if((await lstat(path)).mtimeMs+ttl<Date.now())await rm(path,{recursive:true,force:true});
    }
  }
  private urls(session:Session,config:OnlyOfficeConfig){
    const base=config.callbackBaseUrl+'/_onlyoffice/session/'+session.id+'/'+session.cap;
    return {source:base+'/source',callback:base+'/callback'};
  }
  private launch(session:Session,config:OnlyOfficeConfig){
    const {source,callback}=this.urls(session,config);
    const editor={
      documentType:session.format==='docx'?'word':'cell',
      document:{fileType:session.format,key:session.id,title:session.name,url:source,
        permissions:{edit:true,comment:true,review:true}},
      editorConfig:{lang:'zh',mode:'edit',callbackUrl:callback,user:{id:sha(identity(session.owner)).slice(0,32),name:'云舱用户'},customization:{forcesave:true}},
      type:'desktop',width:'100%',height:'100%',
    };
    return {sessionId:session.id,apiScriptUrl:config.publicUrl+'/web-apps/apps/api/documents/api.js',
      config:{...editor,token:sign({...editor,exp:Math.floor((session.created+ttl)/1000)},config.jwtSecret)},
      name:session.name,revision:session.sourceRevision};
  }
  async open(owner:DirectPrincipal,input:OpenRequest){
    const req=openSchema.parse(input),config=this.requireConfig();
    if(req.relayOrigin&&!allowsRelay(config))throw failure(400,'此编辑服务没有本机转发入口。');
    await this.options.assertAccess(owner);
    if(!await this.checkHealth(config))throw failure(503,'主机无法连接 ONLYOFFICE Docs。');
    await this.cleanup();
    const id=idFor(owner,req.requestId);
    return this.serial(id,async()=>{
      let prior:Session|undefined;
      try{prior=await this.read(id);}catch(e){if((e as {status?:number}).status!==404)throw e;}
      const store=await this.checkMember({owner,threadId:req.threadId,documentId:req.documentId});
      if(prior){
        if(prior.threadId!==req.threadId||prior.documentId!==req.documentId||prior.relayOrigin!==req.relayOrigin||
          req.revision!==undefined&&req.revision!==prior.sourceRevision||prior.binding!==binding(config)||prior.finalStatus)
          throw failure(409,'此编辑请求已用于另一份文件、版本或已关闭的会话。');
        return this.launch(prior,config);
      }
      const doc=await store.get(req.threadId,req.documentId);
      if(doc.originalKind!=='docx'&&doc.originalKind!=='xlsx')throw failure(415,'ONLYOFFICE 当前可编辑已导入的 DOCX 和 XLSX。');
      if(req.revision!==undefined&&req.revision!==doc.revision)throw failure(409,'文件已有更新，请刷新后打开。');
      const file=await store.downloadNative(req.threadId,req.documentId,doc.revision);
      if(file.bytes.length>maxOfficeBytes)throw failure(413,'此文档超过 50 MB。');
      await this.options.assertAccess(owner);
      const session:Session={id,owner:{...owner},cap:randomBytes(32).toString('hex'),binding:binding(config),created:Date.now(),relayOrigin:req.relayOrigin,
        threadId:req.threadId,documentId:req.documentId,name:doc.name,format:doc.originalKind,sourceRevision:doc.revision,
        revision:doc.revision,state:'editing',lastDigest:sha(file.bytes),receipts:[]};
      const temporary=join(this.options.directory,'.opening-'+randomUUID());
      await mkdir(temporary,{mode:0o700});
      try{
        await writeFile(join(temporary,'source.bin'),file.bytes,{mode:0o600,flag:'wx'});
        await atomicHistoryJson(join(temporary,'session.json'),session);
        await rename(temporary,this.folder(id));
      }finally{await rm(temporary,{recursive:true,force:true});}
      return this.launch(session,config);
    });
  }
  private async bound(id:string,cap:string,config:OnlyOfficeConfig){
    const session=await this.read(id);
    if(session.cap!==cap||session.binding!==binding(config))throw failure(403,'ONLYOFFICE 会话授权无效。');
    return session;
  }
  private async owned(owner:DirectPrincipal,id:string){
    await this.options.assertAccess(owner);
    const session=await this.read(id);
    if(identity(owner)!==identity(session.owner))throw failure(403,'此编辑会话属于其他设备。');
    return session;
  }
  async status(owner:DirectPrincipal,id:string){
    const session=await this.owned(owner,id);
    return {sessionId:id,revision:session.revision,state:session.state,message:session.message,
      finalized:session.state==='closed',canRecover:!!session.recoveryDigest,expiresAt:session.created+ttl};
  }
  /** Recreate an editor configuration from the authenticated session on the host. */
  async hostLaunch(owner:DirectPrincipal,id:string){
    const config=this.requireConfig();
    const session=await this.owned(owner,id);
    if(!allowsRelay(config)||session.binding!==binding(config)||session.finalStatus||session.recoveryDigest)
      throw failure(409,'当前文档会话无法在主机上继续编辑，请重新打开文件。');
    await this.checkMember(session);
    return this.launch(session,config);
  }
  private async file(session:Session,path:string){
    const bytes=await readFile(join(this.folder(session.id),path));
    await this.options.assertAccess(session.owner);
    return {bytes,name:session.name,mime:'application/vnd.openxmlformats-officedocument.'+
      (session.format==='docx'?'wordprocessingml.document':'spreadsheetml.sheet')};
  }
  async source(id:string,cap:string,authorization?:string){
    const config=this.requireConfig(),session=await this.bound(id,cap,config);
    assertDownload(authorization,config.jwtSecret,this.urls(session,config).source);
    await this.checkMember(session);
    return this.file(session,'source.bin');
  }
  async recovery(owner:DirectPrincipal,id:string){
    const session=await this.owned(owner,id);
    if(!session.recoveryDigest)throw failure(404,'此会话没有可恢复的编辑副本。');
    await this.checkMember(session);
    return this.file(session,session.recoveryDigest+'.bin');
  }
  private remember(session:Session,event:string,digest:string){
    session.receipts.push({event,digest});
    if(session.receipts.length>256)session.receipts.shift();
  }
  private async applyPending(session:Session,store:Store){
    const p=session.pending!;
    const path=join(this.folder(session.id),p.digest+'.bin');
    let revision:number;
    try{
      const bytes=await readFile(path);
      if(sha(bytes)!==p.digest)throw failure(503,'待保存的 ONLYOFFICE 文件不完整。');
      await this.options.assertAccess(session.owner);
      const doc=await store.saveEditedOfficeFile(session.threadId,session.documentId,{requestId:p.requestId,revision:p.baseRevision},bytes);
      revision=doc.revision;
    }catch(error){
      const conflict=(error as {status?:number}).status===409;
      session.state=conflict?'conflict':'error';
      session.message=conflict?'原文档已有改动，编辑副本已保留，可下载后核对。':'保存未确认，当前编辑副本已保留。';
      await this.record(session);throw error;
    }
    const next:Session={...session,revision,lastDigest:p.digest,state:p.final?'closed':'saved',finalStatus:p.final?2:undefined,
      pending:undefined,message:undefined,recoveryDigest:undefined,receipts:[...session.receipts]};
    this.remember(next,p.event,p.digest);
    // If publishing state fails, leave the on-disk pending receipt and bytes intact.
    await this.record(next);
    Object.assign(session,next);
    await rm(path,{force:true}).catch(()=>{});
  }
  private async result(config:OnlyOfficeConfig,url:string,session:Session){
    const target=resultUrl(url,config,session.relayOrigin);
    const response=await (this.options.request??fetch)(target,{redirect:'error',signal:AbortSignal.timeout(60000)});
    return boundedBody(response,maxOfficeBytes);
  }
  private async retain(session:Session,bytes:Buffer){
    const digest=sha(bytes),path=join(this.folder(session.id),digest+'.bin');
    const temporary=path+'.'+randomUUID()+'.tmp';
    try{
      await writeFile(temporary,bytes,{mode:0o600,flag:'wx'});
      await rename(temporary,path);
    }finally{await rm(temporary,{force:true});}
    return digest;
  }
  async callback(id:string,cap:string,authorization:string|undefined,body:unknown){
    const config=this.requireConfig();
    const message=signedCallback(authorization,body,config.jwtSecret);
    if(message.key!==id)throw failure(403,'ONLYOFFICE 回调不属于此文档。');
    return this.serial(id,async()=>{
      const session=await this.bound(id,cap,config),store=await this.checkMember(session);
      const event=sha(JSON.stringify([message.status,message.url,message.lastsave]));
      if(message.filetype&&message.filetype!==session.format)throw failure(415,'编辑服务返回了其他文件格式。');
      if(session.state==='conflict'&&session.pending){
        // A force-save can conflict while the user is still editing. Keep the
        // final export too, without ever replacing the newer original.
        const prior=session.pending;
        if((message.status===2||message.status===6)&&message.url&&event!==prior.event&&!prior.final){
          const bytes=await this.result(config,message.url,session);
          await this.options.assertAccess(session.owner);
          const digest=await this.retain(session,bytes);
          session.recoveryDigest=digest;
          session.pending={event,digest,requestId:randomUUID(),baseRevision:prior.baseRevision,final:message.status===2};
          await this.record(session);
          if(digest!==prior.digest)await rm(join(this.folder(id),prior.digest+'.bin'),{force:true}).catch(()=>{});
        }
        throw failure(409,session.message??'原文档已发生冲突，请下载编辑副本。');
      }
      if(session.pending){
        const retry=session.pending.event===event;
        await this.applyPending(session,store);
        if(retry)return {error:0};
      }
      if(session.finalStatus===2){
        if(session.receipts.some(receipt=>receipt.event===event)||message.status===4)return {error:0};
        throw failure(409,'此编辑会话已经保存并关闭。');
      }
      if(message.status===1){
        // Docs may reconnect after sending a status-4 disconnect without changes.
        if(!session.recoveryDigest&&session.state!=='error'){session.state='editing';delete session.finalStatus;delete session.message;}
        await this.record(session);return {error:0};
      }
      if(message.status===4){
        if(!session.recoveryDigest&&session.state!=='error'){session.state='closed';session.finalStatus=4;delete session.message;await this.record(session);}
        return {error:0};
      }
      try{
        if(message.status===3||message.status===7){
          if(message.url)session.recoveryDigest=await this.retain(session,await this.result(config,message.url,session));
          session.state='error';session.message='ONLYOFFICE 报告保存失败，请保留或下载编辑副本。';
          await this.record(session);return {error:0};
        }
        if(!message.url)throw failure(400,'ONLYOFFICE 没有提供保存结果。');
        const bytes=await this.result(config,message.url,session),digest=sha(bytes);
        await this.options.assertAccess(session.owner);
        if(session.receipts.some(receipt=>receipt.event===event&&receipt.digest===digest))return {error:0};
        if(digest===session.lastDigest){
          session.state=message.status===2?'closed':'saved';session.finalStatus=message.status===2?2:undefined;
          delete session.message;delete session.recoveryDigest;
          this.remember(session,event,digest);await this.record(session);return {error:0};
        }
        session.recoveryDigest=await this.retain(session,bytes);
        session.pending={event,digest,requestId:randomUUID(),baseRevision:session.revision,final:message.status===2};
        await this.record(session); // Replay this exact UUID and base revision even after process restart.
        await this.applyPending(session,store);
      }catch(error){
        if(!session.pending){
          session.state='error';session.message='未能接收 ONLYOFFICE 保存结果，请检查编辑服务后重试。';await this.record(session);
        }
        throw error;
      }
      return {error:0};
    });
  }
}
