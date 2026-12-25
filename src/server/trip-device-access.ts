import {createHash,randomInt,timingSafeEqual} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';

const digest=(code:string)=>createHash('sha256').update(code).digest();
const denied=()=>Object.assign(Error('查看码无效或已过期，请在保存行程的主机上生成新码。'),{status:403});

/** A full device pairing can be granted read-only access to one host archive. */
export class TripDeviceAccess {
  private issued?:{key:string;requestId:string;code:string;expiresAt:number};
  constructor(private db:DatabaseSync){
    db.exec('CREATE TABLE IF NOT EXISTS trip_view_codes(registration TEXT PRIMARY KEY, archive TEXT NOT NULL, proof BLOB NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS trip_device_views(registration TEXT, device TEXT, archive TEXT NOT NULL, PRIMARY KEY(registration,device))');
  }
  issue(registration:string,archive:string,requestId:string){
    const now=Date.now(),key=JSON.stringify([registration,archive]),old=this.issued;
    if(old?.key===key&&old.requestId===requestId&&old.expiresAt>now){
      const valid=this.db.prepare('SELECT 1 FROM trip_view_codes WHERE registration=? AND archive=? AND proof=? AND expires>? AND attempts>0').get(registration,archive,digest(old.code),now);
      if(valid)return {code:old.code,expiresAt:old.expiresAt};
    }
    const code=String(randomInt(100000000)).padStart(8,'0'),expiresAt=now+10*60000;
    this.db.prepare('INSERT OR REPLACE INTO trip_view_codes VALUES(?,?,?,?,?)').run(registration,archive,digest(code),expiresAt,6);
    this.issued={key,requestId,code,expiresAt};
    return {code,expiresAt};
  }
  archive(registration:string,device:string){
    const row=this.db.prepare('SELECT archive FROM trip_device_views WHERE registration=? AND device=?').get(registration,device);
    return row?String(row.archive):undefined;
  }
  connect(registration:string,device:string,archive:string,code:string){
    this.db.exec('BEGIN IMMEDIATE');
    let allowed=false;
    try{
      allowed=this.archive(registration,device)===archive;
      if(!allowed){
        const row=this.db.prepare('SELECT proof FROM trip_view_codes WHERE registration=? AND archive=? AND expires>? AND attempts>0').get(registration,archive,Date.now());
        if(row&&row.proof instanceof Uint8Array&&timingSafeEqual(row.proof,digest(code))){
          this.db.prepare('INSERT OR REPLACE INTO trip_device_views VALUES(?,?,?)').run(registration,device,archive);
          this.db.prepare('DELETE FROM trip_view_codes WHERE registration=?').run(registration);
          this.issued=undefined;
          allowed=true;
        }else if(row)this.db.prepare('UPDATE trip_view_codes SET attempts=attempts-1 WHERE registration=?').run(registration);
      }
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    if(!allowed)throw denied();
  }
  disconnect(registration:string,device:string){
    this.db.prepare('DELETE FROM trip_device_views WHERE registration=? AND device=?').run(registration,device);
  }
  revoke(registration:string,archive:string){
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('DELETE FROM trip_view_codes WHERE registration=? AND archive=?').run(registration,archive);
      this.db.prepare('DELETE FROM trip_device_views WHERE registration=? AND archive=?').run(registration,archive);
      this.db.exec('COMMIT');this.issued=undefined;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
}
