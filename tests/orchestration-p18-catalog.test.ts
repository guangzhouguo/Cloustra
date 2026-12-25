import {afterEach,expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {join,resolve} from 'node:path';
import {readFileSync,writeFileSync,mkdirSync,rmSync,renameSync,symlinkSync,chmodSync,existsSync} from 'node:fs';
import {spawnSync,spawn} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {CodeProductService,type CodeProfile} from '../src/server/orchestration/code-product.js';
import {CodeCatalog} from '../src/server/orchestration/code-catalog.js';
import {p13Fixture} from './helpers/p13-code.js';
const clean:(()=>void|Promise<void>)[]=[];afterEach(async()=>{for(const c of clean.splice(0).reverse())await c();});
function setup(){const f=p13Fixture();clean.push(()=>{f.store.close();rmSync(f.directory,{recursive:true,force:true});});const {version:_v,workspaceRoot:_w,...contract}=f.contract;
 const profile:CodeProfile={...contract,id:'first',label:'First frozen contract',workerProvider:'codex'};const options={dataDir:join(f.directory,'product'),codexBin:process.execPath,model:'test-model',profiles:[profile]};
 const service=new CodeProductService(options);clean.push(()=>service.close());const catalog=new CodeCatalog(options.dataDir);clean.push(()=>catalog.close());return {f,profile,options,service,catalog};}
const preview=(s:CodeProductService,id:string)=>s.preview({requestId:randomUUID(),profileId:id,objective:'Real registered task'});
it('makes host-appended contracts immediately visible without replacing any old preview or job',async()=>{
 const {profile,options,service,catalog}=setup();const p=preview(service,'first');const old=service.create({requestId:randomUUID(),previewId:p.id,contractHash:p.contractHash});
 const added={...profile,id:'second',label:'Second contract'},request=randomUUID(),r=catalog.register([added],request);expect(r.inserted).toEqual(['second']);expect(service.capabilities().profiles.map(p=>p.id)).toEqual(['first','second']);
 expect(service.detail(old.id).preview).toEqual(p);const p2=preview(service,'second');expect(p2.profileDigest).toMatch(/^[a-f0-9]{64}$/);expect(p2.contractHash).not.toBe(p.contractHash);
 await service.close();const reopened=new CodeProductService({...options,profiles:[]});clean.push(()=>reopened.close());expect(reopened.capabilities().profiles).toHaveLength(2);expect(reopened.detail(old.id).commands).toEqual([]);
 expect(reopened.create({requestId:randomUUID(),previewId:p2.id,contractHash:p2.contractHash}).preview).toEqual(p2);
});
it('retains atomic receipts, accepts key reordering and rejects a reused request with different content',()=>{
 const {profile,catalog}=setup(),p={...profile,id:'next'},id=randomUUID(),r=catalog.register([p],id);const reordered=Object.fromEntries(Object.entries(p).reverse());expect(catalog.register([reordered],id)).toEqual(r);expect(catalog.receipt(id)).toEqual(r);
 expect(()=>catalog.register([{...p,label:'Changed'}],id)).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));expect(catalog.entries()).toHaveLength(2);
});
it('rejects same-id overwrites and validates entire batches before any prefix insertion',()=>{
 const {profile,catalog}=setup();expect(()=>catalog.register([{...profile,id:'prefix'},{...profile,label:'Overwrite'}],randomUUID())).toThrow(expect.objectContaining({code:'CODE_CATALOG_CONFLICT'}));expect(catalog.entries().map(x=>x.id)).toEqual(['first']);
 expect(()=>catalog.register([{...profile,id:'prefix'},{...profile,id:'bad',workspaceRoot:'/tmp/escape'}],randomUUID())).toThrow();expect(catalog.entries()).toHaveLength(1);
 expect(()=>catalog.register([{...profile,id:'deep',workerProvider:'deepseek-code'}],randomUUID())).toThrow();
});
it('bounds persistent capacity and never evicts older definitions',()=>{
 const {profile,catalog}=setup();for(let offset=0;offset<255;offset+=32)catalog.register(Array.from({length:Math.min(32,255-offset)},(_,i)=>({...profile,id:'p'+(offset+i)})),randomUUID());expect(catalog.entries()).toHaveLength(256);
 expect(()=>catalog.register([{...profile,id:'overflow'}],randomUUID())).toThrow(expect.objectContaining({code:'CODE_CATALOG_FULL'}));expect(catalog.entries()[0].value).toEqual(profile);
});
it('database triggers keep contracts, environment and registration receipts immutable',()=>{
 const {options}=setup(),db=new DatabaseSync(join(options.dataDir,'catalog.sqlite'));try{for(const table of ['catalog_profiles','catalog_batches','catalog_environment']){expect(()=>db.exec(`DELETE FROM ${table}`)).toThrow(/immutable/);expect(()=>db.exec(`UPDATE ${table} SET value='{}'`)).toThrow(/immutable/);expect(()=>db.exec(`INSERT OR REPLACE INTO ${table} SELECT * FROM ${table}`)).toThrow(/immutable/);}}finally{db.close();}
});
it('adopts an existing product only with matching legacy seeds and preserves unconfirmed previews',async()=>{
 const {options,service,catalog}=setup(),p=preview(service,'first');await service.close();catalog.close();renameSync(join(options.dataDir,'catalog.sqlite'),join(options.dataDir,'legacy-catalog-saved.sqlite'));
 expect(()=>new CodeProductService({...options,profiles:[]})).toThrow(expect.objectContaining({code:'CODE_CATALOG_LEGACY_SEED_REQUIRED'}));expect(existsSync(join(options.dataDir,'catalog.sqlite'))).toBe(false);
 const adopted=new CodeProductService(options);clean.push(()=>adopted.close());expect(adopted.create({requestId:randomUUID(),previewId:p.id,contractHash:p.contractHash}).preview).toEqual(p);
});
it('rejects changed execution configuration, future schema and dangling link storage',async()=>{
 const {options,service,catalog,f}=setup();await service.close();catalog.close();expect(()=>new CodeProductService({...options,model:'different'})).toThrow(expect.objectContaining({code:'CODE_CATALOG_CONFIG_CONFLICT'}));
 const db=new DatabaseSync(join(options.dataDir,'catalog.sqlite'));db.exec('PRAGMA user_version=2');db.close();expect(()=>new CodeCatalog(options.dataDir)).toThrow(expect.objectContaining({code:'CODE_CATALOG_SCHEMA_UNSUPPORTED'}));
 const d=join(f.directory,'dangling');mkdirSync(d,{mode:0o700});symlinkSync(join(f.directory,'outside.sqlite'),join(d,'catalog.sqlite'));expect(()=>new CodeCatalog(d)).toThrow();expect(existsSync(join(f.directory,'outside.sqlite'))).toBe(false);
});
it('CLI registers through the private catalog while the service keeps serving the same contracts',()=>{
 const {f,profile,options,service}=setup(),path=join(f.directory,'new-profiles.json'),request=randomUUID();writeFileSync(path,JSON.stringify({version:1,profiles:[{...profile,id:'cli'}]}),{mode:0o600});
 const run=(args:string[])=>spawnSync(process.execPath,['--import','tsx','scripts/orchestration-catalog.ts',...args],{cwd:resolve('.'),encoding:'utf8',timeout:15000});
 const r=run(['register','--data-dir',options.dataDir,'--profiles',path,'--request-id',request]);expect(r.status,r.stderr).toBe(0);expect(JSON.parse(r.stdout).inserted).toEqual(['cli']);expect(service.capabilities().profiles.map(x=>x.id)).toContain('cli');
 const receipt=run(['receipt','--data-dir',options.dataDir,'--request-id',request]);expect(receipt.status,receipt.stderr).toBe(0);expect(JSON.parse(receipt.stdout)).toEqual(JSON.parse(r.stdout));chmodSync(path,0o644);expect(run(['register','--data-dir',options.dataDir,'--profiles',path,'--request-id',randomUUID()]).status).not.toBe(0);
});
it('rolls back an actual killed registration and recovers a committed lost ACK exactly once',()=>{
 const {f,profile,options,catalog}=setup(),path=join(f.directory,'crash-profiles.json');writeFileSync(path,JSON.stringify([{...profile,id:'crash'}]),{mode:0o600});const request=randomUUID();
 const runner=(before:boolean)=>`import {readFileSync} from 'node:fs';import {CodeCatalog} from './src/server/orchestration/code-catalog.ts';const c=new CodeCatalog(${JSON.stringify(options.dataDir)});c.register(JSON.parse(readFileSync(${JSON.stringify(path)},'utf8')),${JSON.stringify(request)}${before?",()=>process.kill(process.pid,'SIGKILL')":''});${before?'':"process.kill(process.pid,'SIGKILL');"}`;
 const killed=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',runner(true)],{cwd:resolve('.'),encoding:'utf8',timeout:15000});expect(killed.signal,killed.stderr).toBe('SIGKILL');expect(catalog.entries().map(x=>x.id)).toEqual(['first']);expect(catalog.receipt(request)).toBeUndefined();
 const committed=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',runner(false)],{cwd:resolve('.'),encoding:'utf8',timeout:15000});expect(committed.signal,committed.stderr).toBe('SIGKILL');const receipt=catalog.receipt(request)!;expect(receipt.inserted).toEqual(['crash']);expect(catalog.register(JSON.parse(readFileSync(path,'utf8')),request)).toEqual(receipt);expect(catalog.entries()).toHaveLength(2);
});

it('serializes concurrent CLI additions without losing either immutable contract',async()=>{
 const {f,profile,options,catalog}=setup();
 const calls=['parallelA','parallelB'].map(id=>{const path=join(f.directory,id+'.json');writeFileSync(path,JSON.stringify({version:1,profiles:[{...profile,id}]}),{mode:0o600});return new Promise<{status:number|null;error:string}>((done,no)=>{const child=spawn(process.execPath,['--import','tsx','scripts/orchestration-catalog.ts','register','--data-dir',options.dataDir,'--profiles',path,'--request-id',randomUUID()],{cwd:resolve('.'),stdio:['ignore','ignore','pipe']});let error='';child.stderr.on('data',b=>error+=b);child.once('error',no);child.once('exit',status=>done({status,error}));});});
 for(const r of await Promise.all(calls))expect(r.status,r.error).toBe(0);expect(catalog.entries().map(x=>x.id).sort()).toEqual(['first','parallelA','parallelB']);expect(catalog.revision()).toBe(3);
},20000);

it('rejects missing commit and test files before reserving immutable ids',()=>{const {profile,catalog}=setup();expect(()=>catalog.register([{...profile,id:'bad-baseline',baseline:'0'.repeat(40)}],randomUUID())).toThrow(expect.objectContaining({code:'CODE_SOURCE_BASELINE_INVALID'}));expect(()=>catalog.register([{...profile,id:'bad-file',readFiles:[...profile.readFiles,'missing.test.mjs'],testFiles:['missing.test.mjs'],main:{...profile.main,testFiles:['missing.test.mjs']},workers:{}}],randomUUID())).toThrow(expect.objectContaining({code:'CODE_SOURCE_FILE_MISSING'}));expect(catalog.entries()).toHaveLength(1);});
