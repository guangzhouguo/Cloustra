import {DatabaseSync} from 'node:sqlite';
import {closeSync,constants,existsSync,lstatSync,openSync} from 'node:fs';
import {privatePath,secureDirectory} from '../../shared/private-files.mjs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {passwordBinding,webPasswordOperation,type PasswordBox,type WebPasswordRecord,type WebPasswordStatus} from '../../shared/web-passwords.js';

function checkPrivate(path:string,directory:boolean){
  const s=lstatSync(path);
  if((directory?!s.isDirectory():!s.isFile()||s.nlink!==1)||s.isSymbolicLink()||!privatePath(path,s))
    throw Error('网页密码库的文件权限不正确。');
}
const conflict=()=>Object.assign(Error('密码库记录已更新，请刷新。'),{status:409});
/** Only ciphertext and keyed lookup tags reach this store. The gateway derives both IDs. */
export class BrainWebPasswords{
  private db:DatabaseSync;
  constructor(dataDir:string,accountId:string,brainId:string){
    passwordBinding.parse({accountId,brainId});
    const root=join(dataDir,'web-passwords'),dir=join(root,accountId);
    for(const path of [root,dir]){
      if(!existsSync(path))secureDirectory(path);
      checkPrivate(path,true);
    }
    const path=join(dir,brainId+'.sqlite');
    try{closeSync(openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600));}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    checkPrivate(path,false);
    this.db=new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=4000; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS vault (id INTEGER PRIMARY KEY CHECK(id=1),salt TEXT NOT NULL,verifier TEXT);
      CREATE TABLE IF NOT EXISTS records (site TEXT NOT NULL,id TEXT NOT NULL,revision TEXT NOT NULL,box TEXT NOT NULL,PRIMARY KEY(site,id));`);
    this.db.prepare('INSERT OR IGNORE INTO vault(id,salt) VALUES(1,?)').run(randomBytes(16).toString('base64'));
  }
  dispatch(raw:unknown){
    const op=webPasswordOperation.parse(raw);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const result=this.run(op);
      this.db.exec('COMMIT');return result;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  private run(op:ReturnType<typeof webPasswordOperation.parse>){
    if(op.action==='initialize'){
      this.db.prepare('UPDATE vault SET verifier=? WHERE id=1 AND verifier IS NULL').run(JSON.stringify(op.check));
    }
    const state=this.db.prepare('SELECT salt,verifier FROM vault WHERE id=1').get()!;
    const saved=state.verifier?JSON.parse(String(state.verifier)) as PasswordBox&Pick<WebPasswordStatus,'wrapped'>:null;
    const status:WebPasswordStatus={salt:String(state.salt),check:saved?{iv:saved.iv,data:saved.data}:null,
      ...(saved?.wrapped?{wrapped:saved.wrapped}:{})};
    if(op.action==='initialize'||op.action==='status')return status;
    if(!saved)throw conflict();
    if(op.action==='change-password'){
      // Replace only the verifier and sealed key. Existing records keep their
      // revisions, including the signer and any active recovery envelope.
      const {previous,salt,check,wrapped,recovery}=op;
      const rows=this.db.prepare('SELECT id,revision FROM records WHERE site=?').all(recovery.site);
      if(previous.iv!==saved.iv||previous.data!==saved.data||check.iv===saved.iv||
        (recovery.revision===null?rows.length!==0:rows.length!==1||rows[0].id!==recovery.id||rows[0].revision!==recovery.revision)||
        (recovery.revision!==null&&salt!==status.salt))throw conflict();
      this.db.prepare('UPDATE vault SET salt=?,verifier=? WHERE id=1').run(salt,JSON.stringify({...check,wrapped}));
      return {salt,check,wrapped};
    }
    // A pre-change client must not use cached keys to overwrite a newer vault.
    if(op.generation!==(saved.wrapped?saved.iv:undefined))throw conflict();
    if(op.action==='list'){
      const rows=this.db.prepare('SELECT id,revision,box FROM records WHERE site=? ORDER BY id').all(op.site);
      // The verifier and ciphertexts come from one transaction. Older clients
      // still read just records, and the gateway's request schema is unchanged.
      return {status,records:rows.map(row=>({id:String(row.id),revision:String(row.revision),box:JSON.parse(String(row.box)) as PasswordBox} satisfies WebPasswordRecord))};
    }
    const row=this.db.prepare('SELECT revision,box FROM records WHERE site=? AND id=?').get(op.site,op.id);
    if(op.action==='remove'){
      if(row&&row.revision!==op.revision)throw conflict();
      this.db.prepare('DELETE FROM records WHERE site=? AND id=? AND revision=?').run(op.site,op.id,op.revision);
      return {removed:true};
    }
    const box=JSON.stringify(op.box);
    if(row?.revision===op.next&&row.box===box)return {saved:true};
    if((row?.revision??null)!==op.revision||op.next===op.revision)throw conflict();
    if(!row&&(Number(this.db.prepare('SELECT COUNT(*) AS n FROM records WHERE site=?').get(op.site)!.n)>=40||
      Number(this.db.prepare('SELECT COUNT(*) AS n FROM records').get()!.n)>=5000))throw Object.assign(Error('已达到网页密码库的账号数量上限。'),{status:409});
    this.db.prepare('INSERT INTO records VALUES(?,?,?,?) ON CONFLICT(site,id) DO UPDATE SET revision=excluded.revision,box=excluded.box').run(op.site,op.id,op.next,box);
    return {saved:true};
  }
  close(){this.db.close();}
}
