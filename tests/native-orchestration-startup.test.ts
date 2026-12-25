// @ts-ignore Filesystem subprocess fixture helper.
import {stageRuntimeTooling} from './helpers/runtime-tooling.mjs';
import {afterEach,expect,it} from 'vitest';
import {spawnSync} from 'node:child_process';
import {chmodSync,cpSync,existsSync,linkSync,mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';

const directories:string[]=[];
afterEach(()=>{for(const root of directories.splice(0))rmSync(root,{recursive:true,force:true});});
const keys=['MAC_BUTLER_ORCHESTRATION_ENABLED','MAC_BUTLER_CODE_TASKS_ENABLED','MAC_BUTLER_ORCHESTRATION_CODEX','MAC_BUTLER_CODE_MODEL','MAC_BUTLER_CODE_WORKER_MODEL','MAC_BUTLER_CODE_CREDENTIAL_FILE','MAC_BUTLER_CODE_PROFILES','MAC_BUTLER_DSH_DECISION_TRANSPORT'];
function fixture(channel:'development'|'stable'='development'){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'butler-native-startup-')));directories.push(root);
 const data=join(root,channel==='development'?'.local/development':'.local');
 mkdirSync(data,{recursive:true,mode:0o700});mkdirSync(join(root,'scripts'));
 stageRuntimeTooling(root);
 symlinkSync(resolve('node_modules'),join(root,'node_modules'));
 cpSync(resolve('src/shared/private-files.mjs'),join(root,'src/shared/private-files.mjs'));
 for(const name of ['start.sh','service-start.mjs','codex-desktop-autostart.mjs','codex-discovery.mjs','release-lib.mjs','codex-connection-paths.mjs'])cpSync(resolve('scripts',name),join(root,'scripts',name));
 const release={format:1,application:'mac-butler',version:'1.2.3',buildId:'native-startup',builtAt:'2026-10-24T00:00:00.000Z',revision:'a'.repeat(40),apiVersion:1,channel,tag:channel==='stable'?'v1.2.3':null};
 for(const side of ['server','client']){mkdirSync(join(root,'dist',side),{recursive:true});writeFileSync(join(root,'dist',side,'release-info.json'),JSON.stringify(release));}
 writeFileSync(join(root,'package.json'),'{"type":"module"}');
 // Observe the actual native start wrapper without launching a test daemon.
 const receipt=join(root,'environment.json');
 writeFileSync(join(root,'scripts/lifecycle.mjs'),`import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(receipt)},JSON.stringify(Object.fromEntries(${JSON.stringify([...keys,'MAC_BUTLER_DATA_DIR','MAC_BUTLER_PORT'])}.map(k=>[k,process.env[k]??null]))));`);
 writeFileSync(join(root,'scripts/cloud-inbox-login.mjs'),'');
 const credentialFile=join(root,'credential.yaml'),profilesFile=join(root,'profiles.json');
 writeFileSync(credentialFile,'test reference only',{mode:0o600});writeFileSync(profilesFile,'{"version":1,"profiles":[]}',{mode:0o600});
 const config={version:1,enabled:true,codexBin:process.execPath,mainModel:'codex-model',workerModel:'deepseek-flash',credentialFile,profilesFile};
 const file=join(data,'orchestration-startup.json');
 const save=(value:unknown=config)=>writeFileSync(file,JSON.stringify(value),{mode:0o600});
 // No inherited orchestration flags: the same environment Finder supplies on login.
 const start=(extra:NodeJS.ProcessEnv={})=>spawnSync(join(root,'scripts/start.sh'),[],{cwd:root,env:{HOME:root,PATH:process.env.PATH,BUTLER_NATIVE_CHANNEL:channel,...extra},encoding:'utf8',timeout:15000});
 return {root,data,file,receipt,config,save,start};
}

it('loads persisted contracts and both providers on fresh native launches, preserving port and data identity',()=>{
 const f=fixture();f.save();
 const before=readFileSync(f.file);
 for(let attempt=0;attempt<2;attempt++){
  const result=f.start({MAC_BUTLER_DATA_DIR:'/unrelated/data',MAC_BUTLER_PORT:'4317'});
  expect(result.status,result.stderr).toBe(0);
  expect(JSON.parse(readFileSync(f.receipt,'utf8'))).toEqual({
   MAC_BUTLER_ORCHESTRATION_ENABLED:'1',MAC_BUTLER_CODE_TASKS_ENABLED:'1',MAC_BUTLER_ORCHESTRATION_CODEX:process.execPath,
   MAC_BUTLER_CODE_MODEL:f.config.mainModel,MAC_BUTLER_CODE_WORKER_MODEL:f.config.workerModel,
   MAC_BUTLER_CODE_CREDENTIAL_FILE:f.config.credentialFile,MAC_BUTLER_CODE_PROFILES:f.config.profilesFile,
   MAC_BUTLER_DSH_DECISION_TRANSPORT:null,
   MAC_BUTLER_DATA_DIR:f.data,MAC_BUTLER_PORT:'4327',
  });
 }
 expect(readFileSync(f.file)).toEqual(before);
});

it.each(['json-v1','plugin-v1'])('loads persisted %s transport on cold launches and overrides an inherited selection',decisionTransport=>{
 const f=fixture();f.save({...f.config,decisionTransport});const before=readFileSync(f.file);
 for(let attempt=0;attempt<2;attempt++){
  const result=f.start({MAC_BUTLER_DSH_DECISION_TRANSPORT:decisionTransport==='json-v1'?'plugin-v1':'json-v1'});
  expect(result.status,result.stderr).toBe(0);
  expect(JSON.parse(readFileSync(f.receipt,'utf8')).MAC_BUTLER_DSH_DECISION_TRANSPORT).toBe(decisionTransport);
 }
 expect(readFileSync(f.file)).toEqual(before);
});

it('preserves explicit transport for legacy startup files that omit the optional field',()=>{
 const f=fixture();f.save();expect(f.start({MAC_BUTLER_DSH_DECISION_TRANSPORT:'plugin-v1'}).status).toBe(0);
 expect(JSON.parse(readFileSync(f.receipt,'utf8')).MAC_BUTLER_DSH_DECISION_TRANSPORT).toBe('plugin-v1');
});

it('loads the transport from the existing managed data directory without changing its identity',()=>{
 const f=fixture();f.save({...f.config,decisionTransport:'json-v1'});const before=readFileSync(f.file);
 const data=realpathSync(mkdtempSync(join(tmpdir(),'butler-managed-startup-')));directories.push(data);
 writeFileSync(join(data,'orchestration-startup.json'),JSON.stringify({...f.config,decisionTransport:'plugin-v1'}),{mode:0o600});
 const result=f.start({MAC_BUTLER_MANAGED_HOST:'1',BUTLER_DEV_DATA_DIR:data,BUTLER_DEV_PORT:'4327'});
 expect(result.status,result.stderr).toBe(0);
 expect(JSON.parse(readFileSync(f.receipt,'utf8'))).toMatchObject({MAC_BUTLER_DSH_DECISION_TRANSPORT:'plugin-v1',MAC_BUTLER_DATA_DIR:data,MAC_BUTLER_PORT:'4327'});
 expect(readFileSync(f.file)).toEqual(before);
});

it.each(['sentinel-do-not-log',' plugin-v1',null,1])('rejects invalid decision transport %s before lifecycle without echoing it',decisionTransport=>{
 const f=fixture();f.save({...f.config,decisionTransport});const result=f.start();
 expect(result.status).not.toBe(0);expect(existsSync(f.receipt)).toBe(false);
 expect(result.stdout+result.stderr).not.toContain('sentinel-do-not-log');
});

it('keeps features default-off without a local opt-in and preserves explicit CLI configuration',()=>{
 const f=fixture();expect(f.start().status).toBe(0);
 const value=JSON.parse(readFileSync(f.receipt,'utf8'));for(const key of keys)expect(value[key]).toBeNull();
 expect(f.start({MAC_BUTLER_ORCHESTRATION_ENABLED:'1'}).status).toBe(0);
 expect(JSON.parse(readFileSync(f.receipt,'utf8')).MAC_BUTLER_ORCHESTRATION_ENABLED).toBe('1');
});

it('never enables a stable installation from the development startup file',()=>{
 const f=fixture('stable');f.save({...f.config,decisionTransport:'plugin-v1'});expect(f.start({MAC_BUTLER_DATA_DIR:f.data}).status).toBe(0);
 const value=JSON.parse(readFileSync(f.receipt,'utf8'));for(const key of keys)expect(value[key]).toBeNull();
});

it.each(['public-file','public-directory','symlink','hardlink','directory','invalid-json','oversize','unknown-property','inline-secret','relative-reference','missing-reference','unsafe-reference','missing-executable'])(
 'rejects %s before invoking lifecycle, without echoing configuration values',kind=>{
  const f=fixture();f.save({...f.config,decisionTransport:'plugin-v1'});
  if(kind==='public-file')chmodSync(f.file,0o644);
  if(kind==='public-directory')chmodSync(f.data,0o755);
  if(kind==='symlink'){rmSync(f.file);symlinkSync(f.config.profilesFile,f.file);}
  if(kind==='hardlink')linkSync(f.file,join(f.root,'second-link'));
  if(kind==='directory'){rmSync(f.file);mkdirSync(f.file);}
  if(kind==='invalid-json')writeFileSync(f.file,'invalid sentinel-do-not-log');
  if(kind==='oversize')writeFileSync(f.file,' '.repeat(16385));
  if(kind==='unknown-property')f.save({...f.config,MAC_BUTLER_PORT:'9999'});
  if(kind==='inline-secret')f.save({...f.config,apiKey:'sentinel-do-not-log'});
  if(kind==='relative-reference')f.save({...f.config,profilesFile:'relative.json'});
  if(kind==='missing-reference')rmSync(f.config.profilesFile);
  if(kind==='unsafe-reference')chmodSync(f.config.credentialFile,0o644);
  if(kind==='missing-executable')f.save({...f.config,codexBin:join(f.root,'missing-codex')});
  const result=f.start();expect(result.status).not.toBe(0);expect(existsSync(f.receipt)).toBe(false);
  expect(result.stderr).not.toContain('sentinel-do-not-log');expect(result.stdout).not.toContain('sentinel-do-not-log');
 });
