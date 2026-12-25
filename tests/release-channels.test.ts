import {afterEach,describe,expect,it} from 'vitest';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,mkdirSync,rmSync,symlinkSync,linkSync,cpSync,chmodSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
// @ts-ignore JS build tooling is exercised as a real Node module.
import {createRelease,runtimeEnvironment,assertDevelopmentWorkspace,assertStablePackage,sealDirectory,legacyBuildInfo} from '../scripts/release-lib.mjs';
// @ts-ignore JS packaging entry point is exercised without running packaging.
import {validatePortableBuild,main as packagePortable} from '../scripts/build-portable.mjs';

// @ts-ignore Runtime dependencies of the packaging subprocess, including Windows ACLs.
import {stageRuntimeTooling} from './helpers/runtime-tooling.mjs';
// @ts-ignore Windows uses ACLs instead of POSIX mode bits.
import {secureDirectory} from '../src/shared/private-files.mjs';

const roots:string[]=[];
const directoryLink=process.platform==='win32'?'junction':'dir';
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'butler-release-'));roots.push(root);
 const git=(...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git('init','-b','main');git('config','user.email','test@example.invalid');git('config','user.name','Test');
 writeFileSync(join(root,'package.json'),JSON.stringify({version:'1.2.3'}));
 writeFileSync(join(root,'.gitignore'),'.local/\ndist/\nnode_modules\n');
 git('add','package.json','.gitignore');git('commit','-m','fixture');git('update-ref','refs/remotes/origin/main','HEAD');git('tag','v1.2.3');
 return {root,git};
}
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
it('requires an explicit clean tagged main commit for stable, leaving ordinary builds development',()=>{
 const {root,git}=fixture();expect(createRelease(root).channel).toBe('development');
 expect(createRelease(root,'stable','v1.2.3')).toMatchObject({channel:'stable',tag:'v1.2.3',version:'1.2.3',revision:git('rev-parse','HEAD')});
 expect(()=>createRelease(root,'stable')).toThrow(/tag|标签/i);
 expect(()=>createRelease(root,'stable','v1.2.4')).toThrow();
 writeFileSync(join(root,'untracked.ts'),'unreviewed source');expect(()=>createRelease(root,'stable','v1.2.3')).toThrow(/clean|干净/i);
});
it('rejects stable tags outside main and tags pointing to a different commit',()=>{
 const {root,git}=fixture();git('switch','-c','develop');
 writeFileSync(join(root,'feature.ts'),'new feature');git('add','feature.ts');git('commit','-m','feature');
 expect(()=>createRelease(root,'stable','v1.2.3')).toThrow();
 git('tag','-d','v1.2.3');git('tag','v1.2.3');expect(()=>createRelease(root,'stable','v1.2.3')).toThrow(/main/);
});
it('uses a separate dev port and database even if production variables are inherited',()=>{
 const {root}=fixture(),release=createRelease(root);
 const env=runtimeEnvironment(root,release,{MAC_BUTLER_DATA_DIR:'/production',MAC_BUTLER_PORT:'4317',OTHER:'keep'});
 expect(env).toMatchObject({MAC_BUTLER_PORT:'4327',MAC_BUTLER_DATA_DIR:join(root,'.local/development'),MAC_BUTLER_ROOT:root,OTHER:'keep'});
 expect(()=>runtimeEnvironment(root,release,{BUTLER_DEV_PORT:'4317'})).toThrow();
 expect(()=>runtimeEnvironment(root,release,{BUTLER_DEV_PORT:'4318'})).toThrow();
 expect(runtimeEnvironment(root,release,{BUTLER_PUBLIC_ORIGIN:'https://example.com'}).BUTLER_PUBLIC_ORIGIN).toBe('');
 expect(()=>runtimeEnvironment(root,release,{BUTLER_DEV_PORT:'NaN'})).toThrow();
 expect(runtimeEnvironment(root,release,{BUTLER_DEV_PORT:'4319'}).MAC_BUTLER_PORT).toBe('4319');
 expect(runtimeEnvironment(root,createRelease(root,'stable','v1.2.3'),{MAC_BUTLER_DATA_DIR:'/stable',MAC_BUTLER_PORT:'4320'})).toMatchObject({MAC_BUTLER_DATA_DIR:'/stable',MAC_BUTLER_PORT:'4320'});
});
it('does not inherit the receiver Agent identity or turn capability when starting the host',()=>{
 const {root}=fixture(),release=createRelease(root),home=join(root,'.local/development/agent-workbench/codex-home');
 const parent={HOME:'/fixture/user',CODEX_HOME:home,CLOUSTRA_SOURCE_AUTHORIZE_URL:'http://127.0.0.1:1234/v1/authorize',CLOUSTRA_SOURCE_CAPABILITY:'fixture-turn-only',CODEX_THREAD_ID:'fixture-thread',HTTPS_PROXY:'http://127.0.0.1:7897'};
 const env=runtimeEnvironment(root,release,parent);
 for(const key of ['CODEX_HOME','CLOUSTRA_SOURCE_AUTHORIZE_URL','CLOUSTRA_SOURCE_CAPABILITY','CODEX_THREAD_ID'])expect(env[key]).toBeUndefined();
 expect(env.HTTPS_PROXY).toBe(parent.HTTPS_PROXY);expect(parent.CODEX_HOME).toBe(home);
 // A normal owner-selected login directory is not an ephemeral Agent home.
 expect(runtimeEnvironment(root,release,{CODEX_HOME:'/fixture/owner-codex'}).CODEX_HOME).toBe('/fixture/owner-codex');
 expect(runtimeEnvironment(root,release,{CODEX_HOME:home}).CODEX_HOME).toBeUndefined();
});
it('does not permit an inherited installed flag to move source development state',()=>{
 const {root}=fixture(),release=createRelease(root);
 expect(runtimeEnvironment(root,release,{MAC_BUTLER_INSTALLED:'1',BUTLER_DEV_DATA_DIR:'/wrong',HOME:'/fixture/user'}).MAC_BUTLER_DATA_DIR).toBe(join(root,'.local/development'));
});

describe.each([
 {platform:'darwin',base:'Library/Application Support',stable:'Mac Butler',dev:'Mac Butler Dev'},
 {platform:'linux',base:'.local/share',stable:'mac-butler',dev:'mac-butler-development'},
 {platform:'linux',base:'custom data',variable:'XDG_DATA_HOME',stable:'mac-butler',dev:'mac-butler-development'},
 {platform:'win32',base:'AppData/Local',stable:'Cloustra',dev:'Cloustra Development'},
 {platform:'win32',base:'local data',variable:'LOCALAPPDATA',stable:'Cloustra',dev:'Cloustra Development'},
])('$platform data isolation under $base',({platform,base,variable,stable,dev})=>{
 function layout(installed:boolean){
  const home=mkdtempSync(join(tmpdir(),'butler-user-'));roots.push(home);
  const root=join(home,'payload'),support=join(home,base);
  mkdirSync(root);mkdirSync(support,{recursive:true});
  const release={channel:'development',buildId:'fixture'};
  if(installed)writeFileSync(join(root,'installation.json'),JSON.stringify({format:1,application:'mac-butler',...release}));
  const runtime=(overrides:Record<string,string>={})=>runtimeEnvironment(root,release,{
   HOME:home,...(variable?{[variable]:support}:{}),...overrides,
  },{platform});
  return {root,home,support,runtime};
 }
 it('keeps installed development state external and ignores stable settings',()=>{
  const {root,home,support,runtime}=layout(true);
  const env=runtime({MAC_BUTLER_DATA_DIR:join(support,stable),MAC_BUTLER_PORT:'4317',BUTLER_PUBLIC_ORIGIN:'https://stable.invalid'});
  expect(env).toMatchObject({MAC_BUTLER_DATA_DIR:join(support,dev),MAC_BUTLER_PORT:'4327',BUTLER_PUBLIC_ORIGIN:''});
  const isolated=join(home,'isolated');
  expect(runtime({BUTLER_DEV_DATA_DIR:isolated,BUTLER_DEV_PORT:'4517'})).toMatchObject({MAC_BUTLER_DATA_DIR:isolated,MAC_BUTLER_PORT:'4517'});
  expect(()=>runtime({BUTLER_DEV_DATA_DIR:join(support,stable)})).toThrow(/external/);
  writeFileSync(join(root,'installation.json'),JSON.stringify({format:1,application:'mac-butler',channel:'development',buildId:'different'}));
  expect(()=>runtime()).toThrow(/installation|安装|匹配/i);
 });
 it('allows an independent managed directory but rejects stable and payload paths',()=>{
  const {root,home,support,runtime}=layout(false);
  const data=join(home,'managed/data');
  const managed={MAC_BUTLER_MANAGED_HOST:'1'};
  const env=runtime({...managed,BUTLER_DEV_DATA_DIR:data,BUTLER_DEV_PORT:'57891'});
  expect(env.MAC_BUTLER_DATA_DIR).toBe(data);expect(env.MAC_BUTLER_PORT).toBe('57891');
  expect(env.MAC_BUTLER_ORCHESTRATION_ENABLED).toBeUndefined();expect(env.MAC_BUTLER_CODE_TASKS_ENABLED).toBeUndefined();
  expect(()=>runtime(managed)).toThrow(/explicit data directory/);
  for(const path of ['relative',root,join(root,'payload-data'),join(support,stable)]){
   expect(()=>runtime({...managed,BUTLER_DEV_DATA_DIR:path})).toThrow(/external/);
  }
 });
 it('rejects aliases into stable state and the installed payload before writing',()=>{
  const {root,home,support,runtime}=layout(true);
  symlinkSync(support,join(home,'support-alias'),directoryLink);
  expect(()=>runtime({BUTLER_DEV_DATA_DIR:join(home,'support-alias',stable)})).toThrow(/external/);
  symlinkSync(root,join(home,'payload-alias'),directoryLink);
  expect(()=>runtime({BUTLER_DEV_DATA_DIR:join(home,'payload-alias/state')})).toThrow(/external/);
  expect(existsSync(join(support,stable))).toBe(false);
  expect(existsSync(join(root,'state'))).toBe(false);
 });
});
it('blocks retired development portable packaging before building or installing dependencies',async()=>{
 await expect(packagePortable(['--development','--skip-build','--platform','darwin','--arch','arm64'])).rejects.toThrow(/app:development/);
 await expect(packagePortable(['--development','--skip-build','--platform','linux','--arch','x64'])).rejects.toThrow(/app:development/);
});
it('requires explicit development packaging and a clean matching source revision',()=>{
 const {root}=fixture(),release=createRelease(root);
 for(const part of ['client','server']){
  const directory=join(root,'dist',part);mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'release-info.json'),JSON.stringify(release));
  sealDirectory(directory);
 }
 expect(()=>validatePortableBuild(root,false)).toThrow();
 expect(validatePortableBuild(root,true)).toEqual(release);
 writeFileSync(join(root,'unbuilt-runtime.mjs'),'export const changed=true;');
 expect(()=>validatePortableBuild(root,true)).toThrow(/clean|干净/i);
});
it('ignores stale Sidecar settings across channels while keeping development data isolated',()=>{
 const {root}=fixture(),release=createRelease(root),home='/fixture/user';
 for(const channel of ['development','stable']){
  const env=runtimeEnvironment(root,{...release,channel},{HOME:home,MAC_BUTLER_CODEX_TRANSPORT:'sidecar',CODEX_CLI_PATH:'/existing/.local/codex-launch/codex',MAC_BUTLER_CODEX_BRIDGE_DIR:'/wrong'},{platform:'darwin'});
  expect(env.MAC_BUTLER_CODEX_TRANSPORT).toBe('daemon');
  expect(env.MAC_BUTLER_CODEX_BRIDGE_DIR).toBeUndefined();
  expect(env.MAC_BUTLER_CODEX_LEGACY_BRIDGE_DIR).toBeUndefined();
  expect(env.CODEX_CLI_PATH).toBeUndefined();
  if(channel==='development')expect(env.MAC_BUTLER_DATA_DIR).toBe(join(root,'.local/development'));
 }
});
it('does not overwrite a stable build or a legacy running installation with a developer build',()=>{
 const {root}=fixture();mkdirSync(join(root,'dist/server'),{recursive:true});
 writeFileSync(join(root,'dist/server/release-info.json'),JSON.stringify(createRelease(root,'stable','v1.2.3')));
 expect(()=>assertDevelopmentWorkspace(root)).toThrow();
 rmSync(join(root,'dist'),{recursive:true});mkdirSync(join(root,'.local'));
 writeFileSync(join(root,'.local/server.pid'),String(process.pid));expect(()=>assertDevelopmentWorkspace(root)).toThrow();
});
it('refuses a developer data symlink instead of writing into a stable instance',()=>{
 const {root}=fixture();mkdirSync(join(root,'.local'));mkdirSync(join(root,'stable'));
 symlinkSync(join(root,'stable'),join(root,'.local/development'),directoryLink);
 expect(()=>runtimeEnvironment(root,createRelease(root),{})).toThrow(/symbolic|符号/i);
});
it('rejects stable packaging after runtime source changes or a different clean checkout replaces the build source',()=>{
 const {root,git}=fixture();
 mkdirSync(join(root,'scripts'));symlinkSync(resolve('node_modules'),join(root,'node_modules'),directoryLink);
 stageRuntimeTooling(root);
 for(const name of ['release-lib.mjs','codex-connection-paths.mjs','product-package-lib.mjs','product-release-lib.mjs','build-portable.mjs','stage-document-engine.mjs','bundled-documents.mjs','sparkle-runtime.mjs'])cpSync(resolve('scripts',name),join(root,'scripts',name));
 git('add','scripts','native','src');git('commit','-m','packaging fixtures');git('update-ref','refs/remotes/origin/main','HEAD');git('tag','-f','v1.2.3');
 function build(){
  const release=createRelease(root,'stable','v1.2.3');
  for(const part of ['client','server']){
   const directory=join(root,'dist',part);mkdirSync(directory,{recursive:true});
   writeFileSync(join(directory,'release-info.json'),JSON.stringify(release));
   if(part==='client'){writeFileSync(join(directory,'build-info.json'),JSON.stringify(legacyBuildInfo(release)));writeFileSync(join(directory,'index.html'),'stable');}
   sealDirectory(directory);
  }
 }
 build();expect(assertStablePackage(root).channel).toBe('stable');
 writeFileSync(join(root,'worker.py'),'unreviewed runtime code');expect(()=>assertStablePackage(root)).toThrow(/clean|干净/i);
 function checkDirtyBuild(command:string,args:string[]){
  const result=spawnSync(command,args,{encoding:'utf8'});
  if(result.error)throw result.error;
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/clean|干净/i);
 }
 checkDirtyBuild(process.execPath,[join(root,'scripts/build-portable.mjs'),'--skip-build','--platform','linux','--arch','x64']);
 if(process.platform==='darwin')checkDirtyBuild(process.execPath,[join(root,'scripts/build-portable.mjs'),'--skip-build','--platform','darwin']);
 git('add','worker.py');git('commit','-m','new development');
 expect(()=>assertStablePackage(root)).toThrow();
});

it('requires a private matching workspace opt-in to expose development through its own enrollment',()=>{
 const {root}=fixture(),release=createRelease(root),dir=join(root,'.local/development');
 secureDirectory(dir);
 const marker=join(dir,'development-public.json'),entry=join(dir,'public-entry.json');
 const save=(file:string,value:unknown)=>writeFileSync(file,JSON.stringify(value),{mode:0o600});
 save(entry,{origin:'https://example.com',port:4318});
 expect(runtimeEnvironment(root,release,{}).BUTLER_PUBLIC_ORIGIN).toBe('');
 save(marker,{origin:'https://example.com'});
 const env=runtimeEnvironment(root,release,{BUTLER_PUBLIC_ORIGIN:'https://wrong.example',BUTLER_PUBLIC_PORT:'9000'});
 expect(env.BUTLER_PUBLIC_ORIGIN).toBeUndefined();expect(env.BUTLER_PUBLIC_PORT).toBeUndefined();
 expect(env.MAC_BUTLER_DATA_DIR).toBe(dir);expect(env.MAC_BUTLER_PORT).toBe('4327');
 save(marker,{origin:'https://wrong.example'});expect(()=>runtimeEnvironment(root,release,{})).toThrow(/不一致/);
 save(marker,{origin:'http://example.com'});expect(()=>runtimeEnvironment(root,release,{})).toThrow(/HTTPS/);
 save(marker,{origin:'https://example.com'});
 // Reject a shared file on every platform, including Windows without symlink privileges.
 const alias=join(dir,'other-entry.json');
 linkSync(marker,alias);expect(()=>runtimeEnvironment(root,release,{})).toThrow(/权限/);rmSync(alias);
 if(process.platform!=='win32'){
  chmodSync(marker,0o644);expect(()=>runtimeEnvironment(root,release,{})).toThrow(/权限/);
  chmodSync(marker,0o600);chmodSync(dir,0o755);expect(()=>runtimeEnvironment(root,release,{})).toThrow(/权限/);
  chmodSync(dir,0o700);rmSync(marker);symlinkSync(entry,marker);expect(()=>runtimeEnvironment(root,release,{})).toThrow();
 }
 rmSync(marker);save(marker,{origin:'https://example.com'});rmSync(entry);expect(()=>runtimeEnvironment(root,release,{})).toThrow();
 rmSync(marker);expect(runtimeEnvironment(root,release,{}).BUTLER_PUBLIC_ORIGIN).toBe('');
});


it('rejects simultaneous legacy public enrollment and independent remote preview configuration',()=>{
 const {root}=fixture(),dir=join(root,'.local/development');secureDirectory(dir);
 const save=(name:string,value:unknown)=>writeFileSync(join(dir,name),JSON.stringify(value),{mode:0o600});
 save('public-entry.json',{origin:'https://example.com',port:4318});
 save('development-public.json',{origin:'https://example.com'});
 save('remote-preview.json',{enabled:true,publicPort:4328,previewOrigin:'https://preview.example.com'});
 expect(()=>runtimeEnvironment(root,createRelease(root),{})).toThrow(/同时启用/);
});
