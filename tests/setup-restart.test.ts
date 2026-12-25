import {it,expect} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {beginSetupRestart,desktopUpgradeBlocked} from '../src/server/desktop-updates';
it('blocks new operations before restart and refuses queued UW work or an admitted request',()=>{
 const dir=mkdtempSync(join(tmpdir(),'setup-restart-')),db=new DatabaseSync(join(dir,'uw.sqlite'));
 try{
  db.exec("CREATE TABLE uw_tasks(status TEXT); INSERT INTO uw_tasks VALUES('waiting')");
  expect(()=>beginSetupRestart(dir,0)).toThrow(/任务/);expect(desktopUpgradeBlocked(dir)).toBe(false);
  db.exec('DELETE FROM uw_tasks');expect(()=>beginSetupRestart(dir,1)).toThrow(/任务/);
  const release=beginSetupRestart(dir,0);expect(desktopUpgradeBlocked(dir)).toBe(true);expect(()=>beginSetupRestart(dir,0)).toThrow();release();expect(desktopUpgradeBlocked(dir)).toBe(false);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
