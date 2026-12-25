import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {CodexServerStore} from '../src/server/agent-workbench/store';
import type {ServerSession} from '../src/shared/agent-workbench';
import {localUpdateConfiguration,desktopUpgradeBlocked,desktopUpgradeWorkPending,desktopUpgradeStartupAllowed} from '../src/server/desktop-updates';
const roots:string[]=[];afterEach(()=>roots.splice(0).forEach(p=>rmSync(p,{recursive:true,force:true})));
it('waits for active and unknown native turns, while terminal receipts survive a backend restart',()=>{
 const root=mkdtempSync(join(tmpdir(),'native-drain-'));roots.push(root);const directory=join(root,'brain-inference/native-desktop');mkdirSync(directory,{recursive:true});
 const db=new DatabaseSync(join(directory,'native-desktop.sqlite'));
 try{
  db.exec('CREATE TABLE turns(state TEXT)');
  const insert=db.prepare('INSERT INTO turns VALUES(?)');
  for(const state of ['active','unknown','terminal','released']){
   db.exec('DELETE FROM turns');insert.run(state);
   expect(desktopUpgradeWorkPending(root,0)).toBe(state==='active'||state==='unknown');
   expect(db.prepare('SELECT state FROM turns').get()).toMatchObject({state});
  }
 }finally{db.close();}
});
function fixture(){const root=mkdtempSync(join(tmpdir(),'butler-local-update-')),dataDir=join(root,'state');roots.push(root);mkdirSync(dataDir,{mode:0o700});mkdirSync(join(root,'dist/server'),{recursive:true});const release={version:'1.0.3',channel:'stable',buildId:'stable-fixture',format:1,application:'mac-butler',builtAt:'2026-10-20T00:00:00.000Z',revision:'a'.repeat(40),apiVersion:1,tag:'v1.0.3'};writeFileSync(join(root,'dist/server/release-info.json'),JSON.stringify(release));writeFileSync(join(root,'installation.json'),JSON.stringify({format:1,application:'mac-butler',channel:'stable',buildId:release.buildId}));return{projectRoot:root,dataDir};}
it('reuses private saved enrollment and returns only a bounded update-specific grant',async()=>{
 const f=fixture(),origin='https://example.com',secret='s'.repeat(43);writeFileSync(join(f.dataDir,'cloud-inbox.json'),JSON.stringify({origin,basePath:'/computers/11111111-1111-4111-8111-111111111111',secret}),{mode:0o600});let sent:any;
 const result=await localUpdateConfiguration({...f,fetch:async(url,init)=>{sent={url,init};return Response.json({feedUrl:origin+'/api/hub/updates/stable/appcast.xml',token:'a'.repeat(43)+'.'+'b'.repeat(43),expiresAt:Date.now()+600000});}});
 expect(sent.url).toBe(origin+'/computers/11111111-1111-4111-8111-111111111111/api/hub/updates/access?channel=stable');expect(sent.init.redirect).toBe('error');expect(new Headers(sent.init.headers).get('Authorization')).toBe('Bearer '+secret);expect(JSON.stringify(result)).not.toContain(secret);
});
it('refuses binary replacement from a source workspace',async()=>{const f=fixture();rmSync(join(f.projectRoot,'installation.json'));await expect(localUpdateConfiguration(f)).rejects.toThrow(/Git|源码/);});
it('rejects an update grant pointing outside the saved origin',async()=>{const f=fixture();writeFileSync(join(f.dataDir,'cloud-inbox.json'),JSON.stringify({origin:'https://example.com',secret:'s'.repeat(43)}),{mode:0o600});await expect(localUpdateConfiguration({...f,fetch:async()=>Response.json({feedUrl:'https://evil.test/appcast.xml',token:'a'.repeat(43),expiresAt:Date.now()+600000})})).rejects.toThrow();});
it('blocks mutations for every active or malformed upgrade phase and releases only terminal states',()=>{
 const f=fixture(),directory=join(f.projectRoot,'state Updates');mkdirSync(directory,{mode:0o700});const file=join(directory,'active.json');expect(desktopUpgradeBlocked(f.dataDir)).toBe(false);
 for(const phase of ['preparing','installing','validating','recovering','nonsense']){writeFileSync(file,JSON.stringify({phase}),{mode:0o600});expect(desktopUpgradeBlocked(f.dataDir)).toBe(true);}
 for(const phase of ['committed','restored','cancelled']){writeFileSync(file,JSON.stringify({format:1,dataDir:f.dataDir,phase}),{mode:0o600});expect(desktopUpgradeBlocked(f.dataDir)).toBe(false);}
});
it('recognizes outstanding request work as a reason to postpone installation',()=>{const f=fixture();expect(desktopUpgradeWorkPending(f.dataDir,1)).toBe(true);expect(desktopUpgradeWorkPending(f.dataDir,0)).toBe(false);});
it.each(['sending','running','unknown'] as const)('postpones updates for a Codex Server %s task after its HTTP request ends',state=>{
 const f=fixture(),store=new CodexServerStore(join(f.dataDir,'agent-workbench/codex-server.sqlite'));
 const session:ServerSession={id:'synthetic-server-session',projectId:null,title:'Update guard fixture',cwd:f.projectRoot,nativeThreadId:null,state,turnId:null,model:'fixture',effort:'medium',messages:[],pending:[],error:'',updatedAt:'2026-10-29T00:00:00Z'};
 try{store.save(session);expect(desktopUpgradeWorkPending(f.dataDir,0)).toBe(true);
  for(const state of ['completed','failed','idle'] as const){store.save({...session,state});expect(desktopUpgradeWorkPending(f.dataDir,0)).toBe(false);}
 }finally{store.close();}
});
it('drains background browser jobs and verification after their initiating response has completed',()=>{
 const f=fixture(),db=new DatabaseSync(join(f.dataDir,'browser.sqlite'));db.exec('CREATE TABLE browser_jobs (record TEXT)');
 try{for(const job of [{status:'queued'},{status:'running'},{status:'waiting',verification:{id:'test'}}]){db.exec('DELETE FROM browser_jobs');db.prepare('INSERT INTO browser_jobs VALUES (?)').run(JSON.stringify({job}));expect(desktopUpgradeWorkPending(f.dataDir,0)).toBe(true);}db.exec('DELETE FROM browser_jobs');expect(desktopUpgradeWorkPending(f.dataDir,0)).toBe(false);}finally{db.close();}
});
it('prevents the new build from migrating data while the preparation snapshot is incomplete',()=>{
 const f=fixture(),directory=join(f.projectRoot,'state Updates');mkdirSync(directory,{mode:0o700});const file=join(directory,'active.json');
 writeFileSync(file,JSON.stringify({format:1,dataDir:f.dataDir,phase:'preparing',oldVersion:'1.0.2'}),{mode:0o600});expect(desktopUpgradeStartupAllowed(f.dataDir,'1.0.3')).toBe(false);expect(desktopUpgradeStartupAllowed(f.dataDir,'1.0.2')).toBe(true);
 writeFileSync(file,JSON.stringify({format:1,dataDir:f.dataDir,phase:'installing',oldVersion:'1.0.2'}),{mode:0o600});expect(desktopUpgradeStartupAllowed(f.dataDir,'1.0.3')).toBe(true);
});
