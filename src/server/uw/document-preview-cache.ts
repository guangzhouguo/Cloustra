import {mkdirSync,lstatSync,realpathSync} from 'node:fs';
import {lstat,mkdir,open,readdir,rename,rm,stat} from 'node:fs/promises';import {join,relative,resolve,sep,dirname} from 'node:path';import {createHash,randomUUID} from 'node:crypto';import {DatabaseSync} from 'node:sqlite';import {z} from 'zod';import {historyError,historyJson,withHistoryLock} from './document-history.js';
type Quality='thumbnail'|'preview'|'original';type Key={fileId:string;version:string;page:number;quality:Quality};
interface Asset {key:string;path:string;quality:Quality|'snapshot';size:number;accessed:number}
type DiscoveryRoot='snapshots'|'legacy'|'partials';
interface Discovery {stamp?:string;started?:number;pending?:string[];after?:string}
const discoveryInterval=60*60_000,uuid=z.string().uuid();
const day=86400000,ttl={original:7*day,preview:30*day,thumbnail:90*day,snapshot:day};
const queues=new Map<string,Promise<unknown>>(),inside=(root:string,path:string)=>{const rel=relative(root,path);return rel!==''&&!rel.startsWith('..'+sep)&&rel!=='..'&&!rel.startsWith(sep);};
/** Indexed derivatives only. Sources, histories, commits and delivery inputs are never admitted here. */
export class DocumentPreviewCache {
 readonly directory:string;private readonly owner=randomUUID();private database?:DatabaseSync;private closed=false;private renders=new Map<string,Promise<string>>();
 private readonly discovery:Record<DiscoveryRoot,Discovery>={snapshots:{},legacy:{},partials:{}};
 constructor(private options:{directory:string;readonlyDirectory?:string;legacyDirectory?:string;now?:()=>number;budgetBytes?:number}){this.directory=resolve(options.directory);}
 private get now(){return (this.options.now??Date.now)();}
 private get db(){
  if(this.closed)throw historyError(503,'预览缓存正在关闭。');if(this.database)return this.database;
  mkdirSync(this.directory,{recursive:true,mode:0o700});if(!lstatSync(this.directory).isDirectory())throw historyError(503,'预览缓存目录无效。');
  this.database=new DatabaseSync(join(this.directory,'cache.sqlite'));this.database.exec(`PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000;
   CREATE TABLE IF NOT EXISTS assets(key TEXT PRIMARY KEY,path TEXT NOT NULL,quality TEXT NOT NULL,size INTEGER NOT NULL,accessed INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS asset_age ON assets(quality,accessed);
   CREATE TABLE IF NOT EXISTS leases(id TEXT PRIMARY KEY,key TEXT NOT NULL,owner TEXT NOT NULL,pid INTEGER NOT NULL);`);
  for(const row of this.database.prepare('SELECT DISTINCT pid FROM leases').all())try{process.kill(Number(row.pid),0);}catch(e){if((e as NodeJS.ErrnoException).code==='ESRCH')this.database.prepare('DELETE FROM leases WHERE pid=?').run(Number(row.pid));}
  return this.database;
 }
 private async exclusive<T>(run:()=>Promise<T>):Promise<T>{
  void this.db;const previous=queues.get(this.directory)??Promise.resolve(),job=previous.catch(()=>{}).then(()=>withHistoryLock(this.directory,'cache-index',run));queues.set(this.directory,job);try{return await job;}finally{if(queues.get(this.directory)===job)queues.delete(this.directory);}
 }
 private hash(key:Key){const parsed=z.object({fileId:z.string().min(1).max(200),version:z.string().min(1).max(500),page:z.number().int().min(1).max(200),quality:z.enum(['thumbnail','preview','original'])}).strict().parse(key);return createHash('sha256').update(JSON.stringify(parsed)).digest('hex');}
 private valid(path:string,snapshot=false,legacy=false){
  const root=resolve(legacy?this.options.legacyDirectory??join(this.directory,'legacy'):snapshot?this.options.readonlyDirectory??join(this.directory,'readonly'):join(this.directory,'assets')),rel=relative(root,resolve(path)),parts=rel.split(sep);
  if(!inside(root,resolve(path))||snapshot&&!z.string().uuid().safeParse(rel).success||legacy&&(parts.length!==2||!z.string().uuid().safeParse(parts[0]).success||!/^preview-(?:background-)?\d+-\d+(?:-original|-thumbnail)?\.png$/.test(parts[1])))throw historyError(400,'此路径不属于派生预览缓存。');
  if(!lstatSync(root).isDirectory()||!lstatSync(dirname(path)).isDirectory()||realpathSync(dirname(path))!==(legacy?join(realpathSync(root),parts[0]):realpathSync(root)))throw historyError(400,'预览缓存路径已改变。');return path;
 }
 async lease(key:Key,render:(temporary:string)=>Promise<void>):Promise<{path:string;release():void}>{
  const id=this.hash(key),token=randomUUID();await this.exclusive(async()=>{this.db.prepare('INSERT INTO leases VALUES(?,?,?,?)').run(token,id,this.owner,process.pid);});
  let released=false;const release=()=>{if(released)return;released=true;if(!this.closed)this.db.prepare('DELETE FROM leases WHERE id=? AND owner=?').run(token,this.owner);};
  try{
   const found=await this.exclusive(async()=>{const row=this.db.prepare('SELECT * FROM assets WHERE key=?').get(id) as unknown as Asset|undefined;
    if(row)try{this.valid(row.path);const info=await lstat(row.path);if(info.isFile()&&info.size===row.size){this.db.prepare('UPDATE assets SET accessed=? WHERE key=?').run(this.now,id);return row.path;}}catch{}
   });if(found)return {path:found,release};
   let pending=this.renders.get(id);if(!pending){pending=(async()=>{
    const folder=join(this.directory,'assets');await mkdir(folder,{recursive:true,mode:0o700});const path=join(folder,id+'.png'),temporary=join(folder,`.render-${id}-${randomUUID()}.png`);
    try{await render(temporary);const info=await lstat(temporary);if(!info.isFile()||info.size<1)throw historyError(422,'预览未生成完整内容。');const handle=await open(temporary,'r+');try{await handle.sync();}finally{await handle.close();}
     await this.exclusive(async()=>{await rename(temporary,path);this.db.prepare('INSERT OR REPLACE INTO assets VALUES(?,?,?,?,?)').run(id,path,key.quality,info.size,this.now);});return path;
    }finally{await rm(temporary,{force:true});}
   })();this.renders.set(id,pending);void pending.finally(()=>{if(this.renders.get(id)===pending)this.renders.delete(id);}).catch(()=>{});}
   return {path:await pending,release};
  }catch(error){release();throw error;}
 }
 async holdReadonly():Promise<()=>void>{
  const token=randomUUID();await this.exclusive(async()=>{this.db.prepare('INSERT INTO leases VALUES(?,?,?,?)').run(token,'*readonly*',this.owner,process.pid);});let released=false;return()=>{if(!released&&!this.closed)this.db.prepare('DELETE FROM leases WHERE id=? AND owner=?').run(token,this.owner);released=true;};
 }
 async trackSnapshot(path:string){this.valid(path,true);return this.exclusive(()=>this.trackSnapshotLocked(path));}
 private async trackSnapshotLocked(path:string,accessed=this.now){
  this.valid(path,true);if(!(await lstat(path)).isDirectory())throw historyError(400,'只读快照目录无效。');let size=0;const names=await readdir(path);if(names.length>1024)throw historyError(503,'只读预览资料过多。');
  for(const name of names){const info=await lstat(join(path,name));if(info.isFile())size+=info.size;}
  this.db.prepare('INSERT OR REPLACE INTO assets VALUES(?,?,?,?,?)').run('snapshot:'+resolve(path),resolve(path),'snapshot',size,accessed);
 }
 // New previews register directly. Only recovery needs directory walks, with
 // an hourly fallback for changes below the root or coarse filesystem clocks.
 private async discover(root:string,kind:DiscoveryRoot):Promise<string[]>{
  const scan=this.discovery[kind];
  const info=await lstat(root,{bigint:true}).catch(()=>undefined);
  if(!info?.isDirectory())return [];
  if(scan.pending?.length)return scan.pending.splice(0,32);
  const stamp=`${info.dev}:${info.ino}:${info.mtimeNs}:${info.ctimeNs}`,now=this.now;
  if(!scan.after&&scan.stamp===stamp&&scan.started!==undefined&&now>=scan.started&&now-scan.started<discoveryInterval)return [];
  const names=await readdir(root).catch(()=>undefined);
  if(!names)return [];
  if(!scan.after){scan.stamp=stamp;scan.started=now;}
  if(kind==='partials'){
   const remnants=names.filter(n=>/^\.render-[a-f0-9]{64}-[a-f0-9-]{36}\.png$/.test(n)).slice(0,64);
   if(remnants.length)scan.stamp=undefined; // A lease can end or a partial can age out without changing the directory.
   return remnants;
  }
  // Bound retained names even for large stores. Continue by name when earlier
  // batches have been deleted, so an index shift cannot skip the next folder.
  const folders=names.filter(n=>(!scan.after||n>scan.after)&&uuid.safeParse(n).success).sort();
  scan.pending=folders.slice(0,256);
  scan.after=folders.length>256?scan.pending.at(-1):undefined;
  return scan.pending.splice(0,32);
 }
 private async seedReadonly(){
  if(!this.options.readonlyDirectory)return;const root=resolve(this.options.readonlyDirectory);
  for(const name of await this.discover(root,'snapshots')){
   const path=join(root,name),key='snapshot:'+path;if(this.db.prepare('SELECT 1 FROM assets WHERE key=?').get(key))continue;
   try{const manifest=await historyJson<{sourceSeenAt?:string;updatedAt?:string}>(join(path,'manifest.json')),seen=Date.parse(manifest.sourceSeenAt??manifest.updatedAt??'');await this.trackSnapshotLocked(path,Number.isFinite(seen)?seen:(await stat(path)).mtimeMs);}catch{}
  }
 }
 private async seedLegacyPages(){
  if(!this.options.legacyDirectory)return;const root=resolve(this.options.legacyDirectory);
  for(const id of await this.discover(root,'legacy')){
   const folder=join(root,id);try{if(!(await lstat(folder)).isDirectory())continue;for(const name of (await readdir(folder)).filter(n=>/^preview-(?:background-)?\d+-\d+(?:-original|-thumbnail)?\.png$/.test(n)).slice(0,512)){
    const path=join(folder,name),key='legacy:'+path;if(this.db.prepare('SELECT 1 FROM assets WHERE key=?').get(key))continue;this.valid(path,false,true);const info=await lstat(path);if(!info.isFile())continue;this.db.prepare('INSERT INTO assets VALUES(?,?,?,?,?)').run(key,path,name.endsWith('-original.png')?'original':name.endsWith('-thumbnail.png')?'thumbnail':'preview',info.size,info.mtimeMs);
   }}catch{}
  }
 }
 async collect():Promise<{removed:number;bytes:number}>{
  return this.exclusive(async()=>{
   await this.seedReadonly();await this.seedLegacyPages();let total=Number(this.db.prepare('SELECT coalesce(sum(size),0) AS size FROM assets').get()!.size),removed=0,bytes=0;const budget=this.options.budgetBytes??512*1024*1024,readonlyHeld=!!this.db.prepare("SELECT 1 FROM leases WHERE key='*readonly*'").get();
   const rows=this.db.prepare(`SELECT * FROM assets a WHERE NOT EXISTS(SELECT 1 FROM leases l WHERE l.key=a.key) AND (?=0 OR quality!='snapshot') AND (?=1 OR accessed<=? - CASE quality WHEN 'original' THEN ? WHEN 'preview' THEN ? WHEN 'thumbnail' THEN ? ELSE ? END) ORDER BY CASE quality WHEN 'original' THEN 0 WHEN 'snapshot' THEN 1 WHEN 'preview' THEN 2 ELSE 3 END,accessed LIMIT 1024`).all(readonlyHeld?1:0,total>budget?1:0,this.now,ttl.original,ttl.preview,ttl.thumbnail,ttl.snapshot) as unknown as Asset[];
   for(const row of rows){if(row.quality==='snapshot'&&readonlyHeld||this.db.prepare('SELECT 1 FROM leases WHERE key=?').get(row.key))continue;if(this.now-row.accessed<ttl[row.quality]&&total<=budget)continue;
    try{this.valid(row.path,row.quality==='snapshot',row.key.startsWith('legacy:'));await rm(row.path,{force:true,recursive:row.quality==='snapshot'});this.db.prepare('DELETE FROM assets WHERE key=?').run(row.key);total-=row.size;removed++;bytes+=row.size;}catch{/* Keep an unremovable or unexpected path registered, never broaden deletion. */}
   }
   // Crash-only partial renders have a narrow owned name and a one-day grace period.
   const folder=join(this.directory,'assets');for(const name of await this.discover(folder,'partials')){
    const key=name.slice(8,72);if(this.db.prepare('SELECT 1 FROM leases WHERE key=?').get(key))continue;const path=join(folder,name);try{if(this.now-(await lstat(path)).mtimeMs>=day)await rm(path,{force:true});}catch{}
   }return {removed,bytes};
  });
 }
 async close(){if(this.closed)return;await Promise.allSettled([...this.renders.values()]);if(this.database){this.database.prepare('DELETE FROM leases WHERE owner=?').run(this.owner);this.database.close();}this.closed=true;}
}
