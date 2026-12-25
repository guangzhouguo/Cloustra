import {privatePath} from '../../shared/private-files.mjs';
import {createPrivateDirectory} from './private-storage.js';
/** Append-only authority held by the local host; never exposed as a model/HTTP mutation tool. */
import {DatabaseSync} from 'node:sqlite';
import {constants,openSync,closeSync,lstatSync,mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {safeCodeDirectory} from './code-contract.js';
import {validateCodeProfile,verifyCodeProfileSource,type CodeProfile} from './code-profile.js';
import {catalogValueHash} from './catalog-canonical.js';
import {planCatalogAppend} from './catalog-plan.js';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function fail(code:string):never {throw Object.assign(Error(code),{code,status:409});}
export interface CatalogEnvironment {version:1;providers:('codex'|'deepseek-code')[];binding:string}
export interface CatalogReceipt {version:1;requestId:string;inputHash:string;inserted:string[];reused:string[];total:number;revision:number}
export interface CatalogEntry {id:string;digest:string;value:CodeProfile}
export class CodeCatalog {
 private readonly db:DatabaseSync;private closed=false;readonly environment:CatalogEnvironment;
 constructor(private readonly dataDir:string,initialize?:CatalogEnvironment){
  safeCodeDirectory(dataDir);
  if(!existsSync(dataDir)){if(!initialize)fail('CODE_CATALOG_NOT_INITIALIZED');createPrivateDirectory(dataDir);}
  const root=lstatSync(dataDir);if(!root.isDirectory()||!privatePath(dataDir,root))fail('UNSAFE_STORAGE');
  const path=join(dataDir,'catalog.sqlite');
  if(!existsSync(path)){if(!initialize)fail('CODE_CATALOG_NOT_INITIALIZED');try{const fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);closeSync(fd);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}}
  for(const p of [path,path+'-journal',path+'-wal',path+'-shm']){let s;try{s=lstatSync(p);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT'&&p!==path)continue;throw e;}if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||!privatePath(p,s))fail('UNSAFE_STORAGE');}
  this.db=new DatabaseSync(path);
  try{
   this.db.exec('PRAGMA busy_timeout=2000; PRAGMA synchronous=FULL;');
   this.db.exec('BEGIN IMMEDIATE');
   const version=Number(this.db.prepare('PRAGMA user_version').get()?.user_version);
   if(version===0&&initialize){
    if(this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().length)fail('CODE_CATALOG_SCHEMA_UNSUPPORTED');
    this.db.exec(`CREATE TABLE catalog_environment(id INTEGER PRIMARY KEY CHECK(id=1),value TEXT NOT NULL);
     CREATE TABLE catalog_profiles(id TEXT PRIMARY KEY,digest TEXT NOT NULL,value TEXT NOT NULL,registeredAt INTEGER NOT NULL);
     CREATE TABLE catalog_batches(sequence INTEGER PRIMARY KEY,requestId TEXT UNIQUE NOT NULL,inputHash TEXT NOT NULL,value TEXT NOT NULL);
     CREATE TRIGGER catalog_profiles_no_update BEFORE UPDATE ON catalog_profiles BEGIN SELECT RAISE(ABORT,'immutable catalog'); END;
     CREATE TRIGGER catalog_profiles_no_delete BEFORE DELETE ON catalog_profiles BEGIN SELECT RAISE(ABORT,'immutable catalog'); END;
     CREATE TRIGGER catalog_batches_no_update BEFORE UPDATE ON catalog_batches BEGIN SELECT RAISE(ABORT,'immutable catalog'); END;
     CREATE TRIGGER catalog_batches_no_delete BEFORE DELETE ON catalog_batches BEGIN SELECT RAISE(ABORT,'immutable catalog'); END;
     CREATE TRIGGER catalog_environment_no_update BEFORE UPDATE ON catalog_environment BEGIN SELECT RAISE(ABORT,'immutable catalog'); END;
     CREATE TRIGGER catalog_environment_no_delete BEFORE DELETE ON catalog_environment BEGIN SELECT RAISE(ABORT,'immutable catalog'); END;
     PRAGMA user_version=1;`);
    this.db.prepare('INSERT INTO catalog_environment VALUES(1,?)').run(JSON.stringify(initialize));
   }else if(version!==1)fail('CODE_CATALOG_SCHEMA_UNSUPPORTED');
   // REPLACE would otherwise delete implicitly without DELETE triggers on the
   // default SQLite recursive_triggers setting. Guard duplicate INSERT too.
   this.db.exec(`CREATE TRIGGER IF NOT EXISTS catalog_profiles_no_replace BEFORE INSERT ON catalog_profiles WHEN EXISTS(SELECT 1 FROM catalog_profiles WHERE id=NEW.id) BEGIN SELECT RAISE(ABORT,'immutable catalog'); END;
    CREATE TRIGGER IF NOT EXISTS catalog_batches_no_replace BEFORE INSERT ON catalog_batches WHEN EXISTS(SELECT 1 FROM catalog_batches WHERE requestId=NEW.requestId OR sequence=NEW.sequence) BEGIN SELECT RAISE(ABORT,'immutable catalog'); END;
    CREATE TRIGGER IF NOT EXISTS catalog_environment_no_replace BEFORE INSERT ON catalog_environment WHEN EXISTS(SELECT 1 FROM catalog_environment WHERE id=NEW.id) BEGIN SELECT RAISE(ABORT,'immutable catalog'); END;`);
   const row=this.db.prepare('SELECT value FROM catalog_environment WHERE id=1').get() as {value:string}|undefined;
   if(!row)fail('CODE_CATALOG_CORRUPT');this.environment=JSON.parse(row.value);
   if(this.environment.version!==1||!Array.isArray(this.environment.providers)||this.environment.providers.length<1||this.environment.providers.some(p=>!['codex','deepseek-code'].includes(p))||!/^[a-f0-9]{64}$/.test(this.environment.binding))fail('CODE_CATALOG_CORRUPT');
   if(initialize&&catalogValueHash(initialize)!==catalogValueHash(this.environment))fail('CODE_CATALOG_CONFIG_CONFLICT');
   this.db.exec('COMMIT');
  }catch(e){try{this.db.exec('ROLLBACK');}catch{}this.db.close();throw e;}
 }
 entries():CatalogEntry[]{
  return (this.db.prepare('SELECT id,digest,value FROM catalog_profiles ORDER BY rowid').all() as unknown as {id:string;digest:string;value:string}[]).map(row=>{
   const value=JSON.parse(row.value) as CodeProfile;if(value.id!==row.id||catalogValueHash(value)!==row.digest)fail('CODE_CATALOG_CORRUPT');return {...row,value};
  });
 }
 get(id:string){return this.entries().find(p=>p.id===id);}
 revision(){return Number(this.db.prepare('SELECT COALESCE(MAX(sequence),0) AS n FROM catalog_batches').get()?.n);}
 receipt(id:string):CatalogReceipt|undefined {if(!UUID.test(id))fail('CODE_CATALOG_INVALID');const row=this.db.prepare('SELECT value FROM catalog_batches WHERE requestId=?').get(id) as {value:string}|undefined;return row?JSON.parse(row.value):undefined;}
 snapshot(){this.db.exec('BEGIN');try{const result={entries:this.entries(),revision:this.revision()};this.db.exec('COMMIT');return result;}catch(e){this.db.exec('ROLLBACK');throw e;}}
 /** beforeCommit is an owned-test seam, never a CLI/HTTP option. */
 register(raw:unknown,requestId:string,beforeCommit?:()=>void):CatalogReceipt {
  if(!UUID.test(requestId)||!Array.isArray(raw)||raw.length<1||raw.length>32)fail('CODE_CATALOG_INVALID');
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const inputHash=catalogValueHash(raw),prior=this.receipt(requestId);
   if(prior){if(prior.inputHash!==inputHash)fail('REQUEST_CONFLICT');this.db.exec('COMMIT');return prior;}
   const profiles=raw.map(p=>validateCodeProfile(p,this.dataDir,this.environment.providers));
   const entries=this.entries(),incoming=profiles.map(p=>({id:p.id,digest:catalogValueHash(p)}));
   const plan=planCatalogAppend(entries.map(({id,digest})=>({id,digest})),incoming);
   const checkedSources=new Set<string>();
   for(const entry of plan.insert){const profile=profiles.find(p=>p.id===entry.id)!;const key=catalogValueHash({repo:profile.sourceRepo,baseline:profile.baseline,readFiles:profile.readFiles,testFiles:profile.testFiles,project:profile.project??null});if(!checkedSources.has(key)){verifyCodeProfileSource(profile);checkedSources.add(key);}}
   const revision=this.revision()+1;
   for(const row of plan.insert){const value=profiles.find(p=>p.id===row.id)!;this.db.prepare('INSERT INTO catalog_profiles VALUES(?,?,?,?)').run(row.id,row.digest,JSON.stringify(value),Date.now());}
   const result:CatalogReceipt={version:1,requestId,inputHash,inserted:plan.insert.map(r=>r.id),reused:plan.reused,total:plan.total,revision};
   this.db.prepare('INSERT INTO catalog_batches VALUES(?,?,?,?)').run(revision,requestId,inputHash,JSON.stringify(result));beforeCommit?.();this.db.exec('COMMIT');return result;
  }catch(e){this.db.exec('ROLLBACK');throw e;}
 }
 close(){if(!this.closed){this.closed=true;this.db.close();}}
}
