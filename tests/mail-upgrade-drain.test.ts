import {it,expect} from 'vitest';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {desktopUpgradeWorkPending} from '../src/server/desktop-updates';
it('blocks a host update while a persisted email send can still be in flight',()=>{
 const root=mkdtempSync(join(tmpdir(),'mail-drain-'));mkdirSync(join(root,'mail'));const db=new DatabaseSync(join(root,'mail/mail.sqlite'));
 try{db.exec('CREATE TABLE mail_sends(payload TEXT)');db.prepare('INSERT INTO mail_sends VALUES(?)').run(JSON.stringify({status:'sending'}));expect(desktopUpgradeWorkPending(root,0)).toBe(true);db.prepare('UPDATE mail_sends SET payload=?').run(JSON.stringify({status:'uncertain'}));expect(desktopUpgradeWorkPending(root,0)).toBe(false);}finally{db.close();rmSync(root,{recursive:true,force:true});}
});
