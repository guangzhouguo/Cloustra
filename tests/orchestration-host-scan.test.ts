import {afterEach,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
const roots:string[]=[];
function run(test:string){
 const dir=mkdtempSync(join(tmpdir(),'butler-host-scan-'));roots.push(dir);
 const code=`import {DatabaseSync} from 'node:sqlite';import assert from 'node:assert/strict';import {mkdirSync,readFileSync,symlinkSync} from 'node:fs';import {join} from 'node:path';import {scanManagedData} from ${JSON.stringify(new URL('../scripts/lib/orchestration-host-scan.mjs',import.meta.url).href)};const dir=${JSON.stringify(dir)};
 function fixture(name='session',status='running') {const d=join(dir,name);mkdirSync(d,{recursive:true});const path=join(d,'orchestration.sqlite'),db=new DatabaseSync(path);db.exec('PRAGMA application_id=1296191281; PRAGMA user_version=17; CREATE TABLE runs(id TEXT,body TEXT);CREATE TABLE commands(id TEXT,run_id TEXT,role TEXT,task_id TEXT,attempt INTEGER,status TEXT,body TEXT);CREATE TABLE leases(expires_at INTEGER);CREATE TABLE command_retries(source_command_id TEXT,target_command_id TEXT,run_id TEXT);CREATE TABLE code_state(run_id TEXT,key TEXT,body TEXT);CREATE TABLE gateway_requests(command_id TEXT,run_id TEXT,body TEXT);CREATE TABLE gateway_code_rounds(command_id TEXT,run_id TEXT,body TEXT)');db.prepare('INSERT INTO runs VALUES(?,?)').run('r',JSON.stringify({id:'r',status}));return {db,path};}
 function command(db,id,status,role='main',attempt=null){db.prepare('INSERT INTO commands VALUES(?,?,?,?,?,?,?)').run(id,'r',role,role==='worker'?'task':null,attempt,status,JSON.stringify({id,runId:'r',status,taskRevision:1}));}
 function record(db,key,value){db.prepare('INSERT INTO code_state VALUES(?,?,?)').run('r',key,JSON.stringify(value));}
 ${test}`;
 const result=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8'});expect(result.status,result.stderr+result.stdout).toBe(0);
}
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
describe('read-only managed data scan',()=>{
 it('includes the oldest of 61 sessions and leaves database bytes unchanged',()=>run(`
  let last;for(let i=0;i<61;i++){last=fixture(String(i));if(i===60){command(last.db,'c','unknown');last.db.exec('INSERT INTO leases VALUES(9999999999999)');record(last.db,'test:main:x',{actor:'main',treeHash:'a',state:'unknown'});}last.db.close();}
  const before=readFileSync(last.path),s=scanManagedData(dir);assert.equal(s.sessions,61);assert.equal(s.active,1);assert.equal(s.unknown,2);assert.deepEqual(readFileSync(last.path),before);
 `));
 it('keeps old unknown tests as history only after matching successful retest and settled command',()=>run(`
  const {db,path}=fixture();command(db,'c','completed');record(db,'test:main:old',{actor:'main',treeHash:'a',state:'unknown'});record(db,'test:main:new',{actor:'main',treeHash:'a',state:'completed',passed:true});db.close();const before=readFileSync(path),s=scanManagedData(dir);assert.equal(s.unknown,0);assert.equal(s.historicalUnknown,1);assert.deepEqual(readFileSync(path),before);
 `));
 it('does not treat success on another tree as resolution of an unknown test',()=>run(`
  const {db}=fixture();command(db,'c','completed');record(db,'test:main:old',{actor:'main',treeHash:'a',state:'unknown'});record(db,'test:main:new',{actor:'main',treeHash:'b',state:'completed',passed:true});db.close();assert.equal(scanManagedData(dir).unknown,1);
 `));
 it('requires final evidence as well as completed run to settle historical tests',()=>run(`
  const {db}=fixture('session','completed');command(db,'c','completed');record(db,'test:main:old',{actor:'main',treeHash:'a',state:'unknown'});assert.equal(scanManagedData(dir).unknown,1);record(db,'final',{treeHash:'b'});db.close();assert.equal(scanManagedData(dir).unknown,0);
 `));
 it('never hides a partial effect behind final completion or successful tests',()=>run(`
  const {db}=fixture('session','completed');command(db,'c','completed');record(db,'effect:main:x',{actor:'main',state:'prepared'});record(db,'final',{treeHash:'b'});db.close();assert.equal(scanManagedData(dir).unknown,1);
 `));
 it('requires an explicit successful retry chain for historical Gateway unknown',()=>run(`
  const {db}=fixture();command(db,'old','failed','worker',1);command(db,'new','completed','worker',2);db.prepare('INSERT INTO gateway_requests VALUES(?,?,?)').run('old','r',JSON.stringify({commandId:'old',state:'unknown'}));assert.equal(scanManagedData(dir).unknown,1);db.exec("INSERT INTO command_retries VALUES('old','new','r')");db.close();const s=scanManagedData(dir);assert.equal(s.unknown,0);assert.equal(s.historicalUnknown,1);
 `));
 it('blocks current repair unknown and rejects a corrupt retry cycle',()=>run(`
  const {db}=fixture();command(db,'c','failed','worker',1);db.prepare('INSERT INTO gateway_code_rounds VALUES(?,?,?)').run('c','r',JSON.stringify({state:'unknown'}));assert.equal(scanManagedData(dir).unknown,1);db.exec("INSERT INTO command_retries VALUES('c','c','r')");db.close();assert.throws(()=>scanManagedData(dir),{code:'HOST_SCAN_CORRUPT'});
 `));
 it('fails closed on unknown schema without writing or migrating',()=>run(`
  const {db,path}=fixture();db.exec('PRAGMA user_version=18');db.close();const before=readFileSync(path);assert.throws(()=>scanManagedData(dir),{code:'HOST_SCHEMA_UNSUPPORTED'});assert.deepEqual(readFileSync(path),before);
 `));
 it('keeps product pending conservative and skips workspace SQLite files',()=>run(`
  const db=new DatabaseSync(join(dir,'product.sqlite'));db.exec("CREATE TABLE previews(id TEXT,value TEXT);CREATE TABLE jobs(id TEXT);CREATE TABLE requests(state TEXT);INSERT INTO requests VALUES('pending')");db.close();const f=fixture('workspaces/task');f.db.exec('PRAGMA user_version=999');f.db.close();const s=scanManagedData(dir);assert.equal(s.unknown,1);assert.equal(s.sessions,0);
 `));
 it('detects economics previews before a session is created',()=>run(`
  const db=new DatabaseSync(join(dir,'product.sqlite'));db.exec("CREATE TABLE previews(id TEXT,value TEXT);CREATE TABLE jobs(id TEXT);CREATE TABLE requests(state TEXT)");db.prepare('INSERT INTO previews VALUES(?,?)').run('p',JSON.stringify({economics:{version:1}}));db.close();assert.equal(scanManagedData(dir).economicsVersion,1);
 `));
 it('detects compact receipt policy from previews and standalone economics ledger',()=>run(`
  const db=new DatabaseSync(join(dir,'product.sqlite'));db.exec("CREATE TABLE previews(id TEXT,value TEXT);CREATE TABLE jobs(id TEXT);CREATE TABLE requests(state TEXT)");db.prepare('INSERT INTO previews VALUES(?,?)').run('p',JSON.stringify({economics:{version:1,receiptMode:'compact-v1'}}));db.close();assert.equal(scanManagedData(dir).receiptProjectionVersion,1);
  const other=join(dir,'ledger');mkdirSync(other);const ledger=new DatabaseSync(join(other,'economics.sqlite'));ledger.exec('PRAGMA user_version=1;CREATE TABLE policy(value TEXT);CREATE TABLE calls(key TEXT,body TEXT);CREATE TABLE events(seq INTEGER)');ledger.prepare('INSERT INTO policy VALUES(?)').run(JSON.stringify({version:1,receiptMode:'compact-v1'}));ledger.close();assert.equal(scanManagedData(other).receiptProjectionVersion,1);
 `));
 it('rejects symbolic links and a wrong orchestration application identity',()=>run(`
  const {db}=fixture();db.exec('PRAGMA application_id=0');db.close();assert.throws(()=>scanManagedData(dir),{code:'HOST_SCHEMA_UNSUPPORTED'});symlinkSync('/missing',join(dir,'bad'));assert.throws(()=>scanManagedData(dir),{code:'HOST_PATH_SYMLINK'});
 `));
});

it('detects contract planning in previews and the durable policy without migrating data',()=>run(`
 const db=new DatabaseSync(join(dir,'product.sqlite'));db.exec("CREATE TABLE previews(id TEXT,value TEXT);CREATE TABLE jobs(id TEXT);CREATE TABLE requests(state TEXT)");db.prepare('INSERT INTO previews VALUES(?,?)').run('p',JSON.stringify({economics:{version:1,planningMode:'contract-v1'}}));db.close();const before=readFileSync(join(dir,'product.sqlite'));assert.equal(scanManagedData(dir).contractPlanningVersion,1);assert.deepEqual(readFileSync(join(dir,'product.sqlite')),before);
 const other=join(dir,'ledger');mkdirSync(other);const ledger=new DatabaseSync(join(other,'economics.sqlite'));ledger.exec('PRAGMA user_version=1;CREATE TABLE policy(value TEXT);CREATE TABLE calls(key TEXT,body TEXT);CREATE TABLE events(seq INTEGER)');ledger.prepare('INSERT INTO policy VALUES(?)').run(JSON.stringify({version:1,planningMode:'contract-v1'}));ledger.close();assert.equal(scanManagedData(other).contractPlanningVersion,1);
`));

it('detects workflow reuse before execution to block an incompatible rollback',()=>run(`
 const db=new DatabaseSync(join(dir,'product.sqlite'));db.exec("CREATE TABLE previews(id TEXT,value TEXT);CREATE TABLE jobs(id TEXT);CREATE TABLE requests(state TEXT)");db.prepare('INSERT INTO previews VALUES(?,?)').run('p',JSON.stringify({economics:{version:1,workflowMode:'reuse-v1'}}));db.close();const before=readFileSync(join(dir,'product.sqlite'));assert.equal(scanManagedData(dir).workflowMemoryVersion,1);assert.deepEqual(readFileSync(join(dir,'product.sqlite')),before);
`));
