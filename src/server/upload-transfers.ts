import {privatePath} from '../shared/private-files.mjs';
import express,{type Request,type Response,type RequestHandler,type ErrorRequestHandler} from 'express';
import {constants,mkdirSync,lstatSync,existsSync,chmodSync} from 'node:fs';
import {mkdir,open,rename,rm,link,readdir,lstat} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {basename,join} from 'node:path';
import {homedir} from 'node:os';
import {z} from 'zod';
import {AsyncLocalStorage} from 'node:async_hooks';
import type {Store} from './store.js';
import type {CodexImages} from './codex-images.js';
import type {Attachment} from '../shared/types.js';

export const UPLOAD_CHUNK_BYTES=65536;
const MiB=1024*1024,ID=z.string().uuid().transform(value=>value.toLowerCase()),SHA=z.string().regex(/^[a-f0-9]{64}$/);
const metaSchema=z.object({id:ID,kind:z.enum(['codex-images','attachments','browser-downloads']),name:z.string().min(1).max(1024),threadId:ID.optional(),
  mime:z.string().max(100).regex(/^[\w.+-]+\/[\w.+-]+$/),size:z.number().int().min(1).max(100*MiB),sha256:SHA}).strict();
type Metadata=z.infer<typeof metaSchema>;
interface Row {id:string;owner:string;metadata:string;state:'uploading'|'finalizing'|'complete'|'failed';nextIndex:number;receivedBytes:number;hashes:string;updatedAt:number;size:number}
interface Options {dataDir:string;store:Pick<Store,'addAttachment'|'getAttachment'|'getUploadReceipt'|'hasUploadReceipt'|'recordUploadReceipt'>;
  codexImages:Pick<CodexImages,'save'>;downloadsDirectory?:string;maxTransfers?:number;maxBytes?:number;ttlMs?:number;now?:()=>number}
const fail=(message:string,status=409,code='UPLOAD_CONFLICT')=>Object.assign(new Error(message),{status,code});
const digest=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const receiptKind=(meta:Metadata)=>meta.kind==='codex-images'?'codex-images':'attachments';
const downloadName=(name:string)=>basename(name.replaceAll('\\','/')).replace(/[\x00-\x1f\x7f:]/g,'').slice(0,180)||'download';

/** Exact-byte sequential uploads. A durable finalizing fence refuses another
 * save after an ambiguous crash; acknowledged chunks survive a process restart. */
export class UploadTransfers {
  private directory:string;
  private database?:DatabaseSync;
  private closed=false;
  private timer?:ReturnType<typeof setInterval>;
  private locks=new Map<string,Promise<unknown>>();
  private finalizing=new Map<string,Promise<unknown>>();
  private legacy=new Set<string>();
  private directClaim:(id:string)=>boolean=()=>false;
  private directFinalizer=new AsyncLocalStorage<string>();
  private operations=0;
  private sweeping:Promise<void>|null=null;
  private now:()=>number;
  constructor(private options:Options) {
    this.now=options.now??Date.now;this.directory=join(options.dataDir,'upload-transfers');
  }
  private get db():DatabaseSync {
    if(this.closed)throw fail('上传服务正在关闭。',503);
    if(this.database)return this.database;
    mkdirSync(this.directory,{recursive:true,mode:0o700});
    const stat=lstatSync(this.directory);
    if(!stat.isDirectory()||stat.isSymbolicLink()||!privatePath(this.directory,stat))throw fail('上传暂存目录不可用。',503);
    const database=join(this.directory,'transfers.sqlite');
    if(existsSync(database)){const file=lstatSync(database);if(!file.isFile()||file.isSymbolicLink()||file.nlink!==1)throw fail('上传记录不可用。',503);}
    const db=new DatabaseSync(database);chmodSync(database,0o600);
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS transfers(id TEXT PRIMARY KEY,owner TEXT NOT NULL,metadata TEXT NOT NULL,state TEXT NOT NULL,nextIndex INTEGER NOT NULL,receivedBytes INTEGER NOT NULL,hashes TEXT NOT NULL,updatedAt INTEGER NOT NULL,size INTEGER NOT NULL)');
    this.database=db;
    this.timer=setInterval(()=>{void this.prune().catch(()=>{});},60000);this.timer.unref();
    return db;
  }
  close(){if(this.closed)return;this.closed=true;clearInterval(this.timer);this.database?.close();}
  private owner(value:string){return digest(value);}
  private row(id:string,owner:string):Row {
    const row=this.db.prepare('SELECT * FROM transfers WHERE id=?').get(ID.parse(id)) as unknown as Row|undefined;
    if(!row)throw fail('未找到此上传，请重新选择。',404,'UPLOAD_NOT_FOUND');
    if(row.owner!==this.owner(owner))throw fail('此上传不属于当前配对设备。',403,'UPLOAD_OWNER_MISMATCH');
    if(row.state==='uploading'&&row.updatedAt<this.now()-(this.options.ttlMs??3600000))throw fail('上传已过期，请重新选择。',410,'UPLOAD_EXPIRED');
    return row;
  }
  private result(row:Row) {
    const meta:Metadata=JSON.parse(row.metadata),attachment=this.options.store.getUploadReceipt(row.id,receiptKind(meta));
    if(attachment) {
      if(row.state!=='complete')this.db.prepare("UPDATE transfers SET state='complete',updatedAt=? WHERE id=?").run(this.now(),row.id);
      return {id:row.id,status:'complete' as const,nextIndex:Math.ceil(row.size/UPLOAD_CHUNK_BYTES),receivedBytes:row.size,attachment,...(meta.kind==='browser-downloads'?{savedPath:this.downloadPath(meta)}:{})};
    }
    if(meta.kind==='browser-downloads'&&row.state==='finalizing'&&!this.finalizing.has(row.id)){
      this.db.prepare("UPDATE transfers SET state='uploading',updatedAt=? WHERE id=?").run(this.now(),row.id);row.state='uploading';
    }
    if(row.state==='complete'||row.state==='failed'||row.state==='finalizing'&&!this.finalizing.has(row.id))throw fail('上传保存结果尚不确定，请勿重复提交此上传。',409,'UPLOAD_FINALIZATION_UNCERTAIN');
    return {id:row.id,status:row.state,nextIndex:row.nextIndex,receivedBytes:row.receivedBytes,attachment:undefined,savedPath:undefined};
  }
  status(id:string,owner:string){return this.result(this.row(id,owner));}
  /** Server-only assembly. Both protocols share the original upload ID;
   * the scoped permit bypasses only the exact direct claim, never HTTP claims. */
  setDirectClaims(claimed:(id:string)=>boolean){this.directClaim=claimed;}
  assertDirectAvailable(id:string):void {
    id=ID.parse(id);
    if(this.legacy.has(id)||this.db.prepare('SELECT 1 FROM transfers WHERE id=?').get(id)||this.options.store.hasUploadReceipt(id))throw fail('此上传编号已被保留，请核对原上传结果。');
  }
  withDirectFinalizer<T>(id:string,work:()=>Promise<T>):Promise<T>{return this.directFinalizer.run(ID.parse(id),work);}
  reserveLegacy(id:string):()=>void {
    id=ID.parse(id);
    this.assertDirectAvailable(id);
    if(this.directClaim(id)&&this.directFinalizer.getStore()!==id)throw fail('此上传编号已被保留，请核对原上传结果。');
    this.legacy.add(id);return ()=>{this.legacy.delete(id);};
  }
  async create(input:unknown,owner:string) {
    const meta=metaSchema.parse(input);
    if((meta.kind==='codex-images'||meta.kind==='attachments'&&meta.mime.startsWith('image/'))&&meta.size>20*MiB)throw fail('单张图片不能超过 20 MiB。',413,'UPLOAD_TOO_LARGE');
    await this.prune();
    const previous=this.db.prepare('SELECT * FROM transfers WHERE id=?').get(meta.id) as unknown as Row|undefined;
    if(previous){const row=this.row(meta.id,owner);if(row.metadata!==JSON.stringify(meta))throw fail('上传信息与原记录不一致。');return {created:false,value:this.result(row)};}
    if(this.legacy.has(meta.id)||this.directClaim(meta.id))throw fail('此上传编号正在用于另一上传。');
    if(this.options.store.hasUploadReceipt(meta.id))throw fail('此上传编号已有保存结果，请核对原上传。');
    const totals=this.db.prepare("SELECT count(*) AS count,coalesce(sum(size),0) AS bytes FROM transfers WHERE state IN ('uploading','finalizing')").get()!;
    const count=this.db.prepare('SELECT count(*) AS count FROM transfers').get()!.count as number;
    if(Number(totals.count)>=(this.options.maxTransfers??16)||Number(totals.bytes)+meta.size>(this.options.maxBytes??256*MiB)||count>=1000)throw fail('上传暂存空间正忙，请稍后重试。',503,'UPLOAD_CAPACITY');
    this.db.prepare("INSERT INTO transfers VALUES(?,?,?,'uploading',0,0,'[]',?,?)").run(meta.id,this.owner(owner),JSON.stringify(meta),this.now(),meta.size);
    return {created:true,value:this.result(this.row(meta.id,owner))};
  }
  private async locked<T>(id:string,work:()=>Promise<T>):Promise<T> {
    const previous=this.locks.get(id)??Promise.resolve();
    const next=previous.catch(()=>{}).then(work);this.locks.set(id,next);
    try{return await next;}finally{if(this.locks.get(id)===next)this.locks.delete(id);}
  }
  private async bounded<T>(work:()=>Promise<T>):Promise<T> {
    if(this.operations>=2)throw fail('上传处理正忙，请稍后继续。',503,'UPLOAD_BUSY');
    this.operations++;try{return await work();}finally{this.operations--;}
  }
  private async chunkDirectory(id:string) {
    const path=join(this.directory,ID.parse(id));await mkdir(path,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error;});
    const stat=lstatSync(path);if(!stat.isDirectory()||stat.isSymbolicLink()||!privatePath(path,stat))throw fail('上传暂存目录不可用。',503);
    return path;
  }
  async chunk(id:string,owner:string,index:number,body:Buffer,claimedHash:string) {
    id=ID.parse(id);SHA.parse(claimedHash);
    if(!Number.isSafeInteger(index)||index<0||index>=1600||!Buffer.isBuffer(body)||body.length>UPLOAD_CHUNK_BYTES)throw fail('上传分段格式不正确。',400);
    if(digest(body)!==claimedHash)throw fail('上传分段校验失败。');
    return this.locked(id,()=>this.bounded(async()=>{
      const row=this.row(id,owner),hashes:string[]=JSON.parse(row.hashes);
      if(index<row.nextIndex){if(hashes[index]!==claimedHash)throw fail('已确认分段与本次内容不一致。');return this.result(row);}
      if(row.state!=='uploading')return this.result(row);
      if(index!==row.nextIndex||body.length!==Math.min(UPLOAD_CHUNK_BYTES,row.size-row.receivedBytes)||!body.length)throw fail('上传分段位置或长度不正确。');
      const directory=await this.chunkDirectory(id),target=join(directory,String(index)),temporary=join(directory,`.pending-${randomUUID()}`);
      let file;
      try {
        file=await open(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
        await file.writeFile(body);await file.sync();await file.close();file=undefined;await rename(temporary,target);
        hashes.push(claimedHash);
        this.db.prepare('UPDATE transfers SET nextIndex=?,receivedBytes=?,hashes=?,updatedAt=? WHERE id=?').run(index+1,row.receivedBytes+body.length,JSON.stringify(hashes),this.now(),id);
      } finally {await file?.close().catch(()=>{});await rm(temporary,{force:true}).catch(()=>{});}
      return this.result(this.row(id,owner));
    }));
  }
  async complete(id:string,owner:string):Promise<ReturnType<UploadTransfers['status']>> {
    id=ID.parse(id);this.row(id,owner);
    const existing=this.finalizing.get(id);if(existing)return existing as Promise<ReturnType<UploadTransfers['status']>>;
    const promise=this.locked(id,()=>this.bounded(async()=>{
      const row=this.row(id,owner),before=this.result(row);if(before.status==='complete')return before;
      if(row.state==='finalizing'&&JSON.parse(row.metadata).kind!=='browser-downloads')throw fail('上传保存结果尚不确定。',409,'UPLOAD_FINALIZATION_UNCERTAIN');
      if(row.receivedBytes!==row.size)throw fail('图片尚未完整上传。');
      const meta:Metadata=JSON.parse(row.metadata),hashes:string[]=JSON.parse(row.hashes),chunks:Buffer[]=[];
      const full=createHash('sha256'),directory=await this.chunkDirectory(id);
      for(let index=0;index<row.nextIndex;index++) {
        const file=await open(join(directory,String(index)),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
        try {const stat=await file.stat();if(!stat.isFile()||stat.nlink!==1||stat.size!==Math.min(UPLOAD_CHUNK_BYTES,row.size-index*UPLOAD_CHUNK_BYTES))throw fail('上传分段不可读取。');
          const body=await file.readFile();if(digest(body)!==hashes[index])throw fail('上传分段已改变。');full.update(body);chunks.push(body);
        } finally {await file.close();}
      }
      if(full.digest('hex')!==meta.sha256)throw fail('完整文件校验失败。');
      this.db.prepare("UPDATE transfers SET state='finalizing',updatedAt=? WHERE id=?").run(this.now(),id);
      try {
        const bytes=Buffer.concat(chunks),attachment=meta.kind==='codex-images'?await this.options.codexImages.save(bytes,meta.name,{threadId:meta.threadId,requestId:meta.id}):await this.saveAttachment(bytes,meta);
        this.options.store.recordUploadReceipt(id,receiptKind(meta),attachment.id);
      } catch(error) {
        if(meta.kind==='browser-downloads'){
          // A deterministic, atomically installed file can be verified and its
          // receipt repaired. Retain chunks to recover transient disk failures.
          this.db.prepare("UPDATE transfers SET state='uploading',updatedAt=? WHERE id=?").run(this.now(),id);
          throw error;
        }
        // A rejected saver may have made partial progress. Release staging and
        // its quota, but retain a small permanent fence: never invoke it twice.
        this.db.prepare("UPDATE transfers SET state='failed',hashes='[]',updatedAt=? WHERE id=?").run(this.now(),id);
        await rm(directory,{recursive:true,force:true}).catch(()=>{});
        throw error;
      }
      this.db.prepare("UPDATE transfers SET state='complete',updatedAt=? WHERE id=?").run(this.now(),id);
      await rm(directory,{recursive:true,force:true}).catch(()=>{});
      return this.result(this.row(id,owner));
    }));
    this.finalizing.set(id,promise);try{return await promise;}finally{if(this.finalizing.get(id)===promise)this.finalizing.delete(id);}
  }
  private downloadDirectory(){return this.options.downloadsDirectory??join(homedir(),'Downloads','Cloustra');}
  private downloadPath(meta:Metadata){return join(this.downloadDirectory(),`${meta.id}-${downloadName(meta.name)}`);}
  private async ensureDirectory(directory:string){
    await mkdir(directory,{recursive:true,mode:0o700});
    const stat=lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink())throw fail('附件目录不可用。',503);
  }
  private async saveAttachment(bytes:Buffer,meta:Metadata):Promise<Attachment> {
    if(meta.kind==='browser-downloads'){
      const path=this.downloadPath(meta);
      // Only host download I/O can pause the transfer. Receipt and staging
      // database errors must keep their existing recovery behavior.
      try{await this.writeDownload(bytes,meta,path);}
      catch(error){
        const code=(error as NodeJS.ErrnoException)?.code;
        if(code==='EACCES'||code==='EPERM')throw fail('已暂停。请检查主机的下载文件夹权限后继续保存。',403,'DOWNLOAD_ACCESS_DENIED');
        throw error;
      }
      const existing=this.options.store.getAttachment(meta.id);
      if(existing){if(existing.path!==path||existing.size!==meta.size||existing.mimeType!==meta.mime)throw fail('下载保存记录不一致。');const {path:_,...attachment}=existing;return attachment;}
      return this.options.store.addAttachment({id:meta.id,name:downloadName(meta.name),mimeType:meta.mime,size:meta.size,path});
    }
    const directory=join(this.options.dataDir,'attachments');await this.ensureDirectory(directory);
    const id=randomUUID(),path=join(directory,id),file=await open(path,'wx',0o600);
    try {await file.writeFile(bytes);await file.sync();}finally{await file.close();}
    return this.options.store.addAttachment({id,name:basename(meta.name).replace(/[\x00-\x1f]/g,'').slice(0,240)||'attachment',mimeType:meta.mime,size:bytes.length,path});
  }
  private async writeDownload(bytes:Buffer,meta:Metadata,path:string):Promise<void>{
    const directory=this.downloadDirectory(),temporary=join(directory,`.pending-${meta.id}-${randomUUID()}`);
    await this.ensureDirectory(directory);
    const staging=await open(temporary,'wx',0o600);
    try{
      try{await staging.writeFile(bytes);await staging.sync();}finally{await staging.close();}
      await link(temporary,path).catch(error=>{if(error.code!=='EEXIST')throw error;});
    }finally{await rm(temporary,{force:true}).catch(()=>{});}
    const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const stat=await file.stat();
      if(!stat.isFile()||stat.size!==meta.size||digest(await file.readFile())!==meta.sha256)throw fail('主机下载文件已改变，请勿覆盖。');
      // A crash after link() can leave our staging name pointing at the fully
      // published file. Remove only this transfer's verified inode aliases.
      if(stat.nlink>1)for(const name of await readdir(directory)){
        const prefix=`.pending-${meta.id}-`;
        if(!name.startsWith(prefix)||!ID.safeParse(name.slice(prefix.length)).success)continue;
        const candidate=join(directory,name),pending=await lstat(candidate).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
        if(pending?.isFile()&&pending.dev===stat.dev&&pending.ino===stat.ino)await rm(candidate);
      }
      if((await file.stat()).nlink!==1)throw fail('主机下载文件已改变，请勿覆盖。');
    }finally{await file.close();}
  }
  private prune():Promise<void> {
    if(this.closed)return Promise.resolve();if(this.sweeping)return this.sweeping;
    const pending=(async()=>{
      const expired=this.db.prepare("SELECT * FROM transfers WHERE (state='uploading' AND updatedAt<?) OR state IN ('complete','finalizing','failed')").all(this.now()-(this.options.ttlMs??3600000)) as unknown as Row[];
      for(const row of expired){
        if(this.locks.has(row.id)||this.finalizing.has(row.id))continue;
        // No in-process owner means a finalizing row survived a crash. Retain
        // its identity fence while reclaiming bytes; a receipt still wins.
        if(row.state==='finalizing'&&JSON.parse(row.metadata).kind==='browser-downloads'){
          this.db.prepare("UPDATE transfers SET state='uploading',updatedAt=? WHERE id=?").run(this.now(),row.id);continue;
        }
        if(row.state==='finalizing')this.db.prepare("UPDATE transfers SET state='failed',hashes='[]',updatedAt=? WHERE id=?").run(this.now(),row.id);
        await rm(join(this.directory,row.id),{recursive:true,force:true});
        if(!this.closed&&(row.state==='uploading'||row.state==='complete'&&row.updatedAt<this.now()-7*86400000))this.db.prepare('DELETE FROM transfers WHERE id=?').run(row.id);
      }
    })();this.sweeping=pending;void pending.finally(()=>{if(this.sweeping===pending)this.sweeping=null;}).catch(()=>{});return pending;
  }
}

/** Mount AFTER the app's existing pairing and CSRF middleware. */
export function uploadTransferRoutes(transfers:UploadTransfers,owner:(req:Request,res:Response)=>string|null,options:{bodyTimeoutMs?:number}={}) {
  const router=express.Router();let reading=0;
  const identity:RequestHandler=(req,res,next)=>{const value=owner(req,res);if(!value)return next(fail('请先与 云舱配对。',401,'PAIRING_REQUIRED'));res.locals.transferOwner=value;res.setHeader('Cache-Control','no-store');next();};
  const bodySlot:RequestHandler=(req,res,next)=>{
    if(reading>=2)return next(fail('上传通道正忙，请稍后继续。',503,'UPLOAD_BUSY'));
    reading++;let released=false;
    // A relay may keep an orphaned request open after the phone has given up.
    // Bound only raw body intake; completed bodies/savers have their own life.
    const timer=setTimeout(()=>req.destroy(),Math.max(25,Math.min(15000,options.bodyTimeoutMs??15000)));timer.unref();
    const readComplete=()=>clearTimeout(timer);
    const release=()=>{readComplete();req.removeListener('end',readComplete);if(!released){released=true;reading--;}};
    req.once('end',readComplete);res.once('finish',release);res.once('close',release);next();
  };
  router.use(identity);
  router.post('/',express.json({limit:'4kb',inflate:false}),async(req,res)=>{const result=await transfers.create(req.body,res.locals.transferOwner);res.status(result.created?201:200).json(result.value);});
  router.get('/:id',async(req,res)=>{res.json(transfers.status(String(req.params.id),res.locals.transferOwner));});
  router.put('/:id/chunks/:index',bodySlot,express.raw({type:()=>true,limit:UPLOAD_CHUNK_BYTES,inflate:false}),async(req,res)=>{
    const index=z.string().regex(/^(0|[1-9]\d{0,3})$/).transform(Number).parse(req.params.index);
    res.json(await transfers.chunk(String(req.params.id),res.locals.transferOwner,index,req.body,String(req.header('X-Butler-Chunk-SHA256')??'')));
  });
  router.post('/:id/complete',express.json({limit:'1kb',inflate:false}),async(req,res)=>{z.object({}).strict().parse(req.body??{});res.json(await transfers.complete(String(req.params.id),res.locals.transferOwner));});
  const errors:ErrorRequestHandler=(error,_req,res,next)=>{
    // Keep raw-body errors visible to the application's existing byte-count
    // diagnostics. Our typed protocol errors must retain their stop/retry code.
    if(['request.aborted','request.size.invalid','entity.too.large'].includes(error?.type))return next(error);
    const known=new Set(['UPLOAD_CONFLICT','UPLOAD_NOT_FOUND','UPLOAD_OWNER_MISMATCH','UPLOAD_EXPIRED','UPLOAD_FINALIZATION_UNCERTAIN','UPLOAD_TOO_LARGE','UPLOAD_CAPACITY','UPLOAD_BUSY','PAIRING_REQUIRED','DOWNLOAD_ACCESS_DENIED']);
    if(known.has(error?.code))return res.status(error.status).json({error:error.message,code:error.code});
    const status=error instanceof z.ZodError?400:[400,409,413,415,422].includes(error?.status)?error.status:500;
    res.status(status).json({error:status<500?'上传内容或格式不正确，请重新选择。':'上传暂时无法保存，请稍后核对。',code:'UPLOAD_FAILED'});
  };
  router.use(errors);
  return router;
}
