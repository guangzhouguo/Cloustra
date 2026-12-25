import {isMacDownloadsPath} from './mac-downloads.js';
import {constants,mkdirSync} from 'node:fs';
import {access,lstat,mkdir,open,readdir,realpath,link,rm,stat} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {basename,dirname,extname,join,relative,resolve,sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {homedir} from 'node:os';
import {textPreviewKind} from '../../shared/uw-documents.js';
import {fileAdmissionSchema,type FileAdmission,type SessionFile,type SessionFileScope,type SessionFileEntry} from '../../shared/session-files.js';
import {historyError,withHistoryLock} from './document-history.js';
import {z} from 'zod';
const hash=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
const uuid=z.string().uuid();
const contains=(root:string,path:string)=>{const rel=relative(root,path);return !rel.startsWith('..'+sep)&&rel!=='..'&&!rel.startsWith(sep);};
async function availableUploadPath(folder:string,name:string):Promise<string>{
 const exists=(path:string)=>lstat(path).then(()=>true,error=>{
  if((error as NodeJS.ErrnoException).code==='ENOENT')return false;
  throw error;
 });
 const base=join(folder,name);
 if(!await exists(base))return base;
 // Pasted screenshots commonly all have the same name. Read the directory
 // once, then verify the candidate using the filesystem's own case rules.
 const names=new Set(await readdir(folder)),extension=extname(name),stem=name.slice(0,name.length-extension.length);
 for(let n=2;;n++){
  const candidate=`${stem} (${n})${extension}`;
  if(!names.has(candidate)&&!await exists(join(folder,candidate)))return join(folder,candidate);
 }
}
const MAX_BYTES=50*1024*1024;
const queues=new Map<string,Promise<unknown>>();
type Context={sessionId?:string;cwd:string;projectRoots:string[]};
type Intent={request:string;session:string;fingerprint:string;origin:string;id:string;path:string;digest:string;size:number;state:string};
/** Stable, host-owned registry. Main files are ordinary Session files; the DB holds identity and receipts only. */
export class SessionFileStore {
 private db:DatabaseSync;private directory:string;
 constructor(private options:{dataDir:string;readContext:(threadId:string)=>Promise<Context>;assertThread:(threadId:string)=>void|Promise<void>}){
  this.directory=resolve(options.dataDir,'session-file-registry');mkdirSync(this.directory,{recursive:true,mode:0o700});
  this.db=new DatabaseSync(join(this.directory,'files.sqlite'));this.db.exec(`PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000;
   CREATE TABLE IF NOT EXISTS scopes(session TEXT PRIMARY KEY,root TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS aliases(alias TEXT PRIMARY KEY,session TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,session TEXT NOT NULL,path TEXT NOT NULL,origin TEXT NOT NULL,UNIQUE(session,path),UNIQUE(session,origin));
   CREATE TABLE IF NOT EXISTS admissions(request TEXT PRIMARY KEY,session TEXT NOT NULL,fingerprint TEXT NOT NULL,origin TEXT NOT NULL,id TEXT NOT NULL,path TEXT NOT NULL,digest TEXT NOT NULL,size INTEGER NOT NULL,state TEXT NOT NULL);`);
 }
 close(){this.db.close();}
 private async lock<T>(run:()=>Promise<T>):Promise<T>{
  const previous=queues.get(this.directory)??Promise.resolve();const task=previous.catch(()=>{}).then(()=>withHistoryLock(this.directory,'registry',run));queues.set(this.directory,task);
  try{return await task;}finally{if(queues.get(this.directory)===task)queues.delete(this.directory);}
 }
 private async authorized(threadId:string){uuid.parse(threadId);await this.options.assertThread(threadId);}
 private async scoped(threadId:string):Promise<SessionFileScope>{
  const context=await this.options.readContext(threadId);if(context.sessionId)uuid.parse(context.sessionId);
  const alias=this.db.prepare('SELECT session FROM aliases WHERE alias=?').get(threadId) as {session:string}|undefined;
  const workspace=context.sessionId?this.db.prepare('SELECT session FROM aliases WHERE alias=?').get(context.sessionId) as {session:string}|undefined:undefined;
  const sessionId=alias?.session??workspace?.session??context.sessionId??threadId;
  if(alias&&workspace&&alias.session!==workspace.session)throw historyError(409,'会话目录存在归属冲突，请核对原会话。');
  let bound=this.db.prepare('SELECT root FROM scopes WHERE session=?').get(sessionId) as {root:string}|undefined;
  if(!bound){
   const cwd=await realpath(context.cwd).catch(()=>resolve(context.cwd));const roots=await Promise.all(context.projectRoots.map(p=>realpath(p).catch(()=>undefined)));
   const root=roots.filter((p):p is string=>!!p&&contains(p,cwd)).sort((a,b)=>b.length-a.length)[0];
   let target=join(resolve(this.options.dataDir),'session-files',sessionId);
   if(root)try{
    await access(root,constants.W_OK);const parent=join(root,'sessions');await mkdir(parent,{recursive:true,mode:0o700});
    if((await realpath(parent))!==parent)throw historyError(403,'会话目录不可使用外部符号链接。');
    const proposed=join(parent,sessionId);await mkdir(proposed,{recursive:true,mode:0o700});if((await realpath(proposed))!==proposed)throw historyError(403,'会话目录归属无效。');target=proposed;
   }catch(error){if((error as {status?:number}).status===403)throw error;}
   await mkdir(target,{recursive:true,mode:0o700});target=await realpath(target);
   this.db.prepare('INSERT INTO scopes(session,root) VALUES(?,?)').run(sessionId,target);bound={root:target};
  }
  for(const id of [threadId,context.sessionId].filter((s):s is string=>!!s))this.db.prepare('INSERT OR IGNORE INTO aliases(alias,session) VALUES(?,?)').run(id,sessionId);
  if(await realpath(bound.root)!==bound.root)throw historyError(403,'会话目录已改变。');
  const directory=join(bound.root,'files'),chatDirectory=join(bound.root,'chat-files');
  for(const dir of [directory,chatDirectory]){await mkdir(dir,{recursive:true,mode:0o700});if(await realpath(dir)!==dir)throw historyError(403,'文件目录不可使用外部符号链接。');}
  return {sessionId,threadId,root:bound.root,directory,chatDirectory};
 }
 async scope(threadId:string){await this.authorized(threadId);return this.lock(()=>this.scoped(threadId));}
 private name(input:string){if(!input||input!==basename(input)||input==='.'||input==='..'||/[\x00-\x1f\\/]/.test(input)||Buffer.byteLength(input)>240)throw historyError(400,'文件名称无效。');return input;}
 // A host path may become a writable reference only inside the owning project's ordinary files.
 private async projectFile(threadId:string,path:string,background=false):Promise<boolean>{
  const context=await this.options.readContext(threadId);
  const rootPaths=context.projectRoots.length?context.projectRoots:[context.cwd];
  for(const rootPath of rootPaths){
   if(!rootPath||background&&isMacDownloadsPath(rootPath))continue;
   const root=await realpath(rootPath).catch(()=>undefined);
   if(!root||contains(root,homedir())||!contains(root,path))continue;
   const parts=relative(root,path).split(sep);
   if(parts[0]!=='sessions'&&parts.every(part=>part&& !part.startsWith('.')))return true;
  }
  return false;
 }
 async linkedProjectPath(threadId:string,fileId:string,legacyPath?:string,background=false):Promise<string|undefined>{
  await this.authorized(threadId);
  const row=this.db.prepare('SELECT f.path,f.origin,s.root FROM files f JOIN aliases a ON a.session=f.session JOIN scopes s ON s.session=f.session WHERE a.alias=? AND f.id=?').get(threadId,fileId) as {path:string;origin:string;root:string}|undefined;
  if(!row||contains(join(row.root,'chat-files'),row.path))return;
  const candidate=row.origin.startsWith('path:')?row.origin.slice(5):legacyPath;
  if(background&&candidate&&isMacDownloadsPath(candidate))return;
  if(candidate&&!contains(row.root,candidate)&&await this.projectFile(threadId,candidate,background))return candidate;
 }
 private async describe(scope:SessionFileScope,row:{id:string;session:string;path:string;origin?:string}):Promise<SessionFile>{
  const actual=await realpath(row.path);if(row.session!==scope.sessionId||actual!==row.path||(!contains(scope.root,actual)&&(row.origin!=='path:'+actual||!await this.projectFile(scope.threadId,actual))))throw historyError(403,'文件不在所属会话目录中。');
  const bytes=await this.checkedBytes(actual);return {id:row.id,sessionId:row.session,path:actual,name:basename(actual),digest:hash(bytes),size:bytes.length};
 }
 async entries(threads?:ReadonlySet<string>,options:{id?:string;background?:boolean}={}):Promise<SessionFileEntry[]>{
  const ids=threads?[...threads]:undefined;if(ids&&!ids.length)return [];
  const markers=ids?.map(()=>'?').join(','),filter=ids?` AND alias IN (${markers})`:'';
  const rows=this.db.prepare(`SELECT f.*,s.root,(SELECT alias FROM aliases WHERE session=f.session${filter} ORDER BY rowid LIMIT 1) AS threadId FROM files f JOIN scopes s ON s.session=f.session ${ids?`WHERE EXISTS (SELECT 1 FROM aliases WHERE session=f.session${filter})`:''} ORDER BY f.rowid DESC LIMIT 10000`).all(...(ids?[...ids,...ids]:[])) as unknown as Array<{id:string;session:string;path:string;root:string;threadId:string;origin:string}>;
  const allowed=new Map<string,Promise<boolean>>(),result:SessionFileEntry[]=[];
  for(const row of rows){
   if(options.id&&row.id!==options.id)continue;
   if(!allowed.has(row.threadId))allowed.set(row.threadId,this.authorized(row.threadId).then(()=>true,()=>false));if(!await allowed.get(row.threadId))continue;
   // A catalog row grants no read access. Actions below resolve only their requested ID.
   const deferred=options.background&&isMacDownloadsPath(row.path);
   let info;if(!deferred)try{const actual=await realpath(row.path);if(actual===row.path&&(contains(row.root,actual)||row.origin==='path:'+actual&&await this.projectFile(row.threadId,actual,options.background)))info=await stat(actual);}catch{}
   result.push({id:row.id,sessionId:row.session,threadId:row.threadId,path:row.path,name:basename(row.path),size:info?.size??0,available:deferred||!!info?.isFile(),...(info?{updatedAt:info.mtime.toISOString()}:{})});
  }return result;
 }
 async assertOwner(threadId:string,fileId:string):Promise<void>{
  await this.authorized(threadId);uuid.parse(fileId);
  const alias=this.db.prepare('SELECT session FROM aliases WHERE alias=?').get(threadId) as {session:string}|undefined;
  const row=alias?this.db.prepare('SELECT id FROM files WHERE id=? AND session=?').get(fileId,alias.session):undefined;
  if(!row)throw historyError(404,'文件不属于当前会话。');
 }
 /** Read registered origins without importing files or requiring the source to still exist. */
 async sourcePaths(threadId:string):Promise<Map<string,string>>{
  await this.authorized(threadId);
  const alias=this.db.prepare('SELECT session FROM aliases WHERE alias=?').get(threadId) as {session:string}|undefined;
  if(!alias)return new Map();
  const rows=this.db.prepare('SELECT id,path,origin FROM files WHERE session=?').all(alias.session) as unknown as Array<{id:string;path:string;origin:string}>;
  const paths=new Map<string,string>();
  for(const row of rows){
   paths.set(row.path,row.id);
   if(row.origin.startsWith('path:'))paths.set(row.origin.slice(5),row.id);
  }
  return paths;
 }
 async get(threadId:string,fileId:string){await this.authorized(threadId);uuid.parse(fileId);return this.lock(async()=>{
  const scope=await this.scoped(threadId),row=this.db.prepare('SELECT * FROM files WHERE id=? AND session=?').get(fileId,scope.sessionId) as {id:string;session:string;path:string}|undefined;
  if(!row)throw historyError(404,'文件不属于当前会话。');return this.describe(scope,row);
 });}
 private async checkedBytes(path:string){
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{const before=await handle.stat();if(!before.isFile())throw historyError(400,'请选择普通文件。');if(before.size>MAX_BYTES&&!textPreviewKind(path))throw historyError(413,'仅支持不超过 50 MB 的文件。');
   const buffer=Buffer.alloc(before.size+1);let offset=0;while(offset<buffer.length){const part=await handle.read(buffer,offset,buffer.length-offset,offset);if(!part.bytesRead)break;offset+=part.bytesRead;}
   const after=await handle.stat(),current=await stat(path);if((after.size>MAX_BYTES||offset>MAX_BYTES)&&!textPreviewKind(path))throw historyError(413,'仅支持不超过 50 MB 的文件。');const bytes=buffer.subarray(0,offset);
   if(before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs||after.ino!==current.ino||after.dev!==current.dev||after.mtimeMs!==current.mtimeMs||bytes.length!==after.size)throw historyError(409,'源文件正在变化，请核对后重试。');return bytes;
  }finally{await handle.close();}
 }
 async admitPath(threadId:string,path:string,options:FileAdmission){await this.authorized(threadId);const opts=fileAdmissionSchema.parse(options);return this.lock(async()=>{
  const scope=await this.scoped(threadId),lexical=resolve(path),actual=await realpath(lexical);
  if(contains(scope.root,lexical)&&!contains(scope.root,actual))throw historyError(403,'符号链接指向会话目录外。');
  const name=this.name(opts.name??basename(actual)),origin='path:'+actual,fingerprint=hash(JSON.stringify([scope.sessionId,origin,name,opts.purpose]));
  const reference=contains(scope.root,actual)||opts.purpose==='file'&&await this.projectFile(threadId,actual);
  return this.admit(scope,origin,fingerprint,opts.requestId,name,opts.purpose,async()=>this.checkedBytes(actual),reference?actual:undefined);
 });}
 async admitBytes(threadId:string,bytes:Buffer,name:string,options:FileAdmission){await this.authorized(threadId);if(bytes.length>MAX_BYTES&&!textPreviewKind(name))throw historyError(413,'仅支持不超过 50 MB 的文件。');const opts=fileAdmissionSchema.parse(options),safe=this.name(opts.name??name),copy=Buffer.from(bytes);return this.lock(async()=>{
  const scope=await this.scoped(threadId),origin='upload:'+opts.requestId,fingerprint=hash(JSON.stringify([scope.sessionId,hash(copy),safe,opts.purpose]));
  return this.admit(scope,origin,fingerprint,opts.requestId,safe,opts.purpose,async()=>copy);
 });}
 private async admit(scope:SessionFileScope,origin:string,fingerprint:string,requestId:string,name:string,purpose:'file'|'chat',load:()=>Promise<Buffer>,mapped?:string):Promise<SessionFile>{
  let intent=this.db.prepare('SELECT * FROM admissions WHERE request=?').get(requestId) as Intent|undefined;
  if(intent&&(intent.fingerprint!==fingerprint||intent.session!==scope.sessionId))throw historyError(409,'此请求已用于其他文件或会话。');
  const row=intent?.state==='complete'?this.db.prepare('SELECT * FROM files WHERE id=?').get(intent.id):this.db.prepare('SELECT * FROM files WHERE session=? AND (origin=? OR path=?)').get(scope.sessionId,origin,mapped??'');
  if(row){
   const found=row as {id:string;session:string;path:string};const value=await this.describe(scope,found);
   if(!intent)this.db.prepare('INSERT INTO admissions VALUES(?,?,?,?,?,?,?,?,?)').run(requestId,scope.sessionId,fingerprint,origin,value.id,value.path,value.digest,value.size,'complete');return value;
  }
  const bytes=await load(),digest=hash(bytes);
  if(intent&&(intent.digest!==digest||intent.size!==bytes.length))throw historyError(409,'未完成导入的源内容已变化，请核对原操作。');
  if(!intent){
   const folder=purpose==='chat'?scope.chatDirectory:scope.directory;
   const target=mapped??await availableUploadPath(folder,name);
   intent={request:requestId,session:scope.sessionId,fingerprint,origin,id:randomUUID(),path:target,digest,size:bytes.length,state:'prepared'};
   this.db.prepare('INSERT INTO admissions VALUES(?,?,?,?,?,?,?,?,?)').run(requestId,scope.sessionId,fingerprint,origin,intent.id,target,digest,bytes.length,'prepared');
  }
  if(!mapped){
   const temporary=join(dirname(intent.path),'.admission-'+requestId+'.tmp');await rm(temporary,{force:true});const handle=await open(temporary,'wx',0o600);
   try{await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}
   try{await link(temporary,intent.path);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST'||hash(await this.checkedBytes(intent.path))!==digest)throw historyError(409,'目标文件已存在，请核对未完成导入。');}finally{await rm(temporary,{force:true});}
  }
  if(hash(await this.checkedBytes(intent.path))!==digest)throw historyError(409,'文件在注册期间发生变化。');
  this.db.exec('BEGIN IMMEDIATE');try{
   this.db.prepare('INSERT INTO files(id,session,path,origin) VALUES(?,?,?,?)').run(intent.id,scope.sessionId,intent.path,origin);
   this.db.prepare("UPDATE admissions SET state='complete' WHERE request=?").run(requestId);this.db.exec('COMMIT');
  }catch(e){this.db.exec('ROLLBACK');throw e;}
  return {id:intent.id,sessionId:scope.sessionId,path:intent.path,name:basename(intent.path),digest,size:bytes.length};
 }
}
