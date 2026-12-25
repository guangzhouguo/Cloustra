import {privatePath,syncDirectory as syncPrivateDirectory} from '../shared/private-files.mjs';
import {constants,lstatSync,mkdirSync,openSync,closeSync} from 'node:fs';
import {open,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
export const BLOCK_BYTES=65536,TRANSFER_TTL=3600000,COMPLETED_RETENTION=7*86400000,STAGING_BYTES=4*1024*1024*1024;
export const transferId=(id:string)=>z.string().uuid().parse(id).toLowerCase();
export const transferError=(code:string,status=409)=>Object.assign(Error(code),{code,status});
export interface TransferRow {id:string;owner:string;kind:'upload'|'download';metadata:string;state:string;confirmedBytes:number;hashes:string;updatedAt:number;reserved:number;resultDigest:string|null;businessId:string|null;completedAt:number|null}
/** One app owns this private database and its matching filesystem namespace.
 * Reservations are committed synchronously before allocating staging bytes. */
export class DirectTransferStore {
 readonly directory:string;
 private database?:DatabaseSync;
 private closed=false;
 constructor(dataDir:string,readonly now:()=>number){this.directory=join(dataDir,'direct-transfers');}
 get db():DatabaseSync {
  if(this.closed)throw transferError('DIRECT_TRANSFERS_CLOSED',503);
  if(this.database)return this.database;
  mkdirSync(this.directory,{recursive:true,mode:0o700});this.checkDirectory(this.directory);
  const path=join(this.directory,'transfers.sqlite');
  try{this.checkFile(path);}catch(error){
   if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
   closeSync(openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600));
  }
  const db=new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;
   CREATE TABLE IF NOT EXISTS transfers(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,metadata TEXT NOT NULL,state TEXT NOT NULL,confirmedBytes INTEGER NOT NULL,hashes TEXT NOT NULL,updatedAt INTEGER NOT NULL,reserved INTEGER NOT NULL,resultDigest TEXT,businessId TEXT UNIQUE);
   UPDATE transfers SET state='uncertain' WHERE kind='upload' AND state='finalizing';`);
  // Older records only had last activity. It is a conservative upper bound
  // for completion; migrate once so subsequent polling cannot extend retention.
  if(!db.prepare('PRAGMA table_info(transfers)').all().some(column=>column.name==='completedAt')){
   db.exec('BEGIN IMMEDIATE');
   try{db.exec("ALTER TABLE transfers ADD COLUMN completedAt INTEGER; UPDATE transfers SET completedAt=updatedAt WHERE kind='upload' AND state='complete'; COMMIT");}
   catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  this.database=db;return db;
 }
 checkDirectory(path:string){const s=lstatSync(path);if(!s.isDirectory()||s.isSymbolicLink()||!privatePath(path,s))throw transferError('DIRECT_STAGING_UNSAFE',503);}
 checkFile(path:string){const s=lstatSync(path);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||!privatePath(path,s))throw transferError('DIRECT_STAGING_UNSAFE',503);}
 row(id:string){return this.db.prepare('SELECT * FROM transfers WHERE id=?').get(transferId(id)) as TransferRow|undefined;}
 all(){return this.db.prepare('SELECT * FROM transfers').all() as unknown as TransferRow[];}
 claimed(id:string){return !!this.db.prepare('SELECT 1 FROM transfers WHERE businessId=?').get(transferId(id));}
 reserve(row:TransferRow){
  // Download snapshots are bounded by available disk, not a product quota.
  // Keep upload reservations independent so downloads cannot consume their budget.
  if(row.kind==='upload'){
   const totals=this.db.prepare("SELECT coalesce(sum(reserved),0) AS bytes,count(*) AS count FROM transfers WHERE kind='upload'").get()!;
   if(Number(totals.bytes)+row.reserved>STAGING_BYTES||Number(totals.count)>=10000)throw transferError('DIRECT_STAGING_CAPACITY',503);
  }
  if(row.businessId&&this.claimed(row.businessId))throw transferError('DIRECT_UPLOAD_CONFLICT');
  this.db.prepare('INSERT INTO transfers VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(row.id,row.owner,row.kind,row.metadata,row.state,row.confirmedBytes,row.hashes,row.updatedAt,row.reserved,row.resultDigest,row.businessId,row.completedAt);
 }
 update(id:string,state:string,confirmedBytes?:number,hashes?:string,resultDigest?:string){
  this.db.prepare("UPDATE transfers SET state=?,confirmedBytes=coalesce(?,confirmedBytes),hashes=coalesce(?,hashes),resultDigest=coalesce(?,resultDigest),updatedAt=?,completedAt=CASE WHEN ?='complete' THEN coalesce(completedAt,?) ELSE completedAt END WHERE id=?").run(state,confirmedBytes??null,hashes??null,resultDigest??null,this.now(),state,this.now(),id);
 }
 path(id:string){return join(this.directory,transferId(id),'data');}
 async createFile(id:string){const dir=join(this.directory,transferId(id));this.checkDirectory(this.directory);await mkdir(dir,{mode:0o700});this.checkDirectory(dir);const file=await open(this.path(id),'wx',0o600);try{await file.sync();}finally{await file.close();}await this.syncDirectory(dir);await this.syncDirectory(this.directory);}
 async syncDirectory(path:string){syncPrivateDirectory(path);}
 async file(id:string,write=false){this.checkDirectory(this.directory);this.checkDirectory(join(this.directory,transferId(id)));this.checkFile(this.path(id));const file=await open(this.path(id),(write?constants.O_RDWR:constants.O_RDONLY)|constants.O_NOFOLLOW|constants.O_NONBLOCK);const s=await file.stat();if(!s.isFile()||s.nlink!==1||!privatePath(this.path(id),s)){await file.close();throw transferError('DIRECT_STAGING_UNSAFE',503);}return file;}
 async removeBytes(id:string){this.checkDirectory(this.directory);await rm(join(this.directory,transferId(id)),{recursive:true,force:true});this.db.prepare('UPDATE transfers SET reserved=0 WHERE id=?').run(id);}
 async remove(id:string){await this.removeBytes(id);this.db.prepare('DELETE FROM transfers WHERE id=?').run(id);}
 close(){if(!this.closed){this.closed=true;this.database?.close();}}
}
