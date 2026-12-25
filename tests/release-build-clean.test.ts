import {afterEach,expect,it} from 'vitest';
import {execFileSync,spawnSync} from 'node:child_process';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
// @ts-ignore Existing release tooling is plain Node ESM.
import {verifyDirectory} from '../scripts/release-lib.mjs';

const roots:string[]=[];
const pluginPath='server/orchestration/dsh-butler-plugin',pluginFiles=['index.js','index.d.ts','file-tools.js','file-tools.d.ts','package.json','cordis.patch.yml'];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(broken=false){
 const root=mkdtempSync(join(tmpdir(),'butler-build-clean-'));roots.push(root);
 const git=(...args:string[])=>execFileSync('git',args,{cwd:root,stdio:'pipe'});
 git('init','-b','main');git('config','user.email','test@example.invalid');git('config','user.name','Test');
 mkdirSync(join(root,'scripts'));mkdirSync(join(root,'src/server'),{recursive:true});
 // Exercise the clean-install path without fetching real release assets.
 writeFileSync(join(root,'scripts/stage-codex-receiver.mjs'),`
  import {mkdirSync,writeFileSync} from 'node:fs';import {join} from 'node:path';
  export function stageCodexReceiver(root,stage){
   const dir=join(stage,'server/brain-inference');mkdirSync(dir,{recursive:true});
   for(const name of ['cloustra-codex-body','codex-code-mode-host'])
    writeFileSync(join(dir,name+(process.platform==='win32'?'.exe':'')),'receiver',{mode:0o755});
  }`);
 writeFileSync(join(root,'scripts/stage-document-engine.mjs'),"import {writeFileSync} from 'node:fs';export function stageDocumentEngine(workers,channel){writeFileSync(workers+'/engine.json',channel)}");
 for(const name of ['build-release.mjs','build-meeting-outline.mjs','codex-edition.mjs','build-server-entry.mjs','build-space-file-io.mjs','build-host-screen.mjs','build-login-preparation.mjs','build-credential-vault.mjs','build-mail-vault.mjs','build-brain-body.mjs','prepare-brain-body.mjs','build-brain-inference.mjs','release-lib.mjs','codex-connection-paths.mjs','host-setup.mjs','codex-connection-install.mjs','codex-desktop-relay.mjs','codex-desktop-sidecar.mjs','codex-discovery.mjs','codex-native-proxy.mjs','codex-native-routing.mjs','codex-native-permissions.mjs','generate-application-help.mjs'])cpSync(resolve('scripts',name),join(root,'scripts',name));
 mkdirSync(join(root,'src/server/room-coordinator'),{recursive:true});
 cpSync(resolve('src/server/room-coordinator/embedding.swift'),join(root,'src/server/room-coordinator/embedding.swift'));
 mkdirSync(join(root,'src/server/copilot'),{recursive:true});
 cpSync(resolve('src/server/copilot/transcribe.swift'),join(root,'src/server/copilot/transcribe.swift'));
 mkdirSync(join(root,'native/desktop/updates'),{recursive:true});
 cpSync(resolve('native/desktop/updates/brain-capabilities.mjs'),join(root,'native/desktop/updates/brain-capabilities.mjs'));
 mkdirSync(join(root,'dist/chrome-extension'),{recursive:true});
 writeFileSync(join(root,'dist/chrome-extension/manifest.json'),JSON.stringify({name:'fixture'}));
 mkdirSync(join(root,'native/desktop/spaces'),{recursive:true});cpSync(resolve('native/desktop/spaces/file-io.c'),join(root,'native/desktop/spaces/file-io.c'));
 cpSync(resolve('native/meeting-outline'),join(root,'native/meeting-outline'),{recursive:true});
 cpSync(resolve('native/host-screen'),join(root,'native/host-screen'),{recursive:true});
 cpSync(resolve('native/login-preparation'),join(root,'native/login-preparation'),{recursive:true});
 cpSync(resolve('native/credential-vault'),join(root,'native/credential-vault'),{recursive:true});
 cpSync(resolve('native/mail-vault'),join(root,'native/mail-vault'),{recursive:true});
 mkdirSync(join(root,'src/shared'),{recursive:true});
 cpSync(resolve('src/shared/application-features.json'),join(root,'src/shared/application-features.json'));
 mkdirSync(join(root,'docs'),{recursive:true});
 cpSync(resolve('docs/application-center.md'),join(root,'docs/application-center.md'));
 for(const name of ['private-files.mjs','desktop-update-work.mjs','windows-private-acl.cjs'])cpSync(resolve('src/shared',name),join(root,'src/shared',name));
 if(process.platform==='win32'){
  // This fixture links the checkout's dependencies. Do not patch a shared SDK.
  writeFileSync(join(root,'scripts/bootstrap-windows.mjs'),'export async function ensureWindowsDocuments(){}');
  writeFileSync(join(root,'scripts/prepare-windows-dependencies.mjs'),'export function prepareWindowsDependencies(){}');
  cpSync(resolve('scripts/build-windows-owned-process.mjs'),join(root,'scripts/build-windows-owned-process.mjs'));
  mkdirSync(join(root,'native/windows'),{recursive:true});
  for(const name of ['CodeSandbox.cs','OwnedProcess.cs'])cpSync(resolve('native/windows',name),join(root,'native/windows',name));
 }
  for(const name of ['uw-document-worker.py','uw-office-worker.py','pdf-preview-worker.py','paint-patch.py','paint_layered.py','host-setup.mjs','codex-connection-install.mjs','codex-connection-paths.mjs','codex-desktop-relay.mjs','codex-desktop-sidecar.mjs','codex-discovery.mjs','codex-native-proxy.mjs','codex-native-routing.mjs','codex-native-permissions.mjs'])cpSync(resolve('scripts',name),join(root,'scripts',name));
  mkdirSync(join(root,'src/server/orchestration/economics'),{recursive:true});
 for(const name of ['quality','routing','receipt-projection','receipt-reference'])cpSync(resolve('src/server/orchestration/economics',name+'.mjs'),join(root,'src/server/orchestration/economics',name+'.mjs'));
 mkdirSync(join(root,'src/server/orchestration/superagent/upstream'),{recursive:true});
 for(const name of ['LICENSE','manifest.json'])cpSync(resolve('src/server/orchestration/superagent/upstream',name),join(root,'src/server/orchestration/superagent/upstream',name));
 mkdirSync(join(root,'src',pluginPath),{recursive:true});
 for(const name of pluginFiles)cpSync(resolve('src',pluginPath,name),join(root,'src',pluginPath,name));
 for(const name of ['multi-agent-lead','multi-agent-lead-v2','multi-agent-lead-v3','multi-agent-lead-v4','cloustra-travel'])cpSync(resolve('skills',name),join(root,'skills',name),{recursive:true});
 symlinkSync(resolve('node_modules'),join(root,'node_modules'),process.platform==='win32'?'junction':'dir');
 const flyai=JSON.parse(readFileSync(resolve('package.json'),'utf8')).devDependencies['@fly-ai/flyai-cli'];
 writeFileSync(join(root,'package.json'),JSON.stringify({version:'1.2.3',type:'module',devDependencies:{'@fly-ai/flyai-cli':flyai}}));
 mkdirSync(join(root,'src/server/travel'));
 writeFileSync(join(root,'src/server/travel/index.ts'),'export {};');
 writeFileSync(join(root,'.gitignore'),'node_modules\ndist\n.local\n');
 writeFileSync(join(root,'index.html'),'<script type="module" src="/main.js"></script>');
 writeFileSync(join(root,'vite.office.config.ts'),"export {default} from './vite.config.mjs';");
 writeFileSync(join(root,'main.js'),'globalThis.testClient=true;');
 writeFileSync(join(root,'vite.config.mjs'),"export default {build:{outDir:'dist/client'},plugins:[{name:'release-fixture',generateBundle(){this.emitFile({type:'asset',fileName:'release-info.json',source:process.env.BUTLER_BUILD_RELEASE});}}]};");
 writeFileSync(join(root,'src/server/index.ts'),broken?'export const value = ;':"export const value = 'current module';");
 writeFileSync(join(root,'tsconfig.server.json'),JSON.stringify({compilerOptions:{target:'ES2022',module:'NodeNext',moduleResolution:'NodeNext',types:[],lib:['ES2022','ESNext.Disposable','DOM'],rootDir:'src',outDir:'dist/server'},include:['src']}));
 git('add','package.json','.gitignore','index.html','main.js','vite.config.mjs','vite.office.config.ts','src','scripts','skills','native','docs','tsconfig.server.json');git('commit','-m','fixture');git('tag','v1.2.3');git('update-ref','refs/remotes/origin/main','HEAD');
 mkdirSync(join(root,'dist/server/shared'),{recursive:true});
 writeFileSync(join(root,'dist/server/shared/development-policy.js'),'OLD FULL DEVELOPMENT RULES');
 mkdirSync(join(root,'.local'),{recursive:true});writeFileSync(join(root,'.local/private-state.keep'),'USER DATA');
 mkdirSync(join(root,'.local/development'));
 for(const name of ['credentials.json','credential-usage.sqlite','workspace.sqlite','computer-enrollment.json'])writeFileSync(join(root,'.local/development',name),'PRIVATE_RUNTIME_CANARY:'+name);
 mkdirSync(join(root,'dist/server/private-state'));writeFileSync(join(root,'dist/server/private-state','credentials.json'),'PRIVATE_RUNTIME_CANARY:obsolete-output');
 return root;
}
it.each(['development','stable'] as const)('does not carry obsolete server modules into a %s release built in a reused checkout',channel=>{
 const root=fixture();
 const args=[join(root,'scripts/build-release.mjs'),channel,...channel==='stable'?['--tag','v1.2.3']:[]];
 const result=spawnSync(process.execPath,args,{cwd:root,encoding:'utf8',timeout:60000});
 expect(result.status,result.stdout+result.stderr).toBe(0);
 for(const name of ['cloustra-codex-body','codex-code-mode-host'])
  expect(existsSync(join(root,'dist/server/server/brain-inference',name+(process.platform==='win32'?'.exe':'')))).toBe(false);
 expect(JSON.parse(readFileSync(join(root,'dist/server/server/brain-inference/receiver-edition.json'),'utf8')).edition).toBe('lite');
 if(process.platform==='darwin')expect(existsSync(join(root,'dist/server/server/room-coordinator/room-embedding'))).toBe(true);
 if(['darwin','linux'].includes(process.platform))expect(existsSync(join(root,'dist/server/server/web-spaces/space-file-io'))).toBe(true);
 expect(existsSync(join(root,'dist/server/shared/development-policy.js'))).toBe(false);
 for(const name of ['private-files.mjs','desktop-update-work.mjs']){
  expect(readFileSync(join(root,'dist/server/shared',name))).toEqual(readFileSync(join(root,'src/shared',name)));
 }
 expect(JSON.parse(readFileSync(join(root,'dist/server/chrome-extension/manifest.json'),'utf8')).name).toBe('fixture');
 expect(readFileSync(join(root,'dist/server/server/index.js'),'utf8')).toContain('current module');
 expect(existsSync(join(root,'dist/server/codex-connection/scripts/host-setup.mjs'))).toBe(true);
 for(const file of ['codex-native-permissions','codex-desktop-sidecar','codex-desktop-relay','codex-connection-install'])
  expect(existsSync(join(root,'dist/server/codex-connection/scripts',file+'.mjs'))).toBe(false);
 expect(readFileSync(join(root,'dist/server/server/orchestration/superagent/upstream/LICENSE'),'utf8')).toContain('DeepSeek Harness Team');
 expect(readFileSync(join(root,'dist/server/release-files.json'),'utf8')).not.toContain('development-policy.js');
 const inventory=verifyDirectory(join(root,'dist/server'));
 expect(inventory['document-workers/engine.json']).toBe(createHash('sha256').update(channel).digest('hex'));
 for(const name of pluginFiles){
  const source=readFileSync(resolve('src',pluginPath,name));
  expect(readFileSync(join(root,'dist/server',pluginPath,name))).toEqual(source);
  expect(inventory[pluginPath+'/'+name]).toBe(createHash('sha256').update(source).digest('hex'));
 }
 if(process.platform==='darwin')expect(existsSync(join(root,'dist/server/native/ButlerScreenControl.app/Contents/MacOS/ButlerScreenControl'))).toBe(true);
 if(process.platform==='darwin')expect(existsSync(join(root,'dist/server/native/ButlerLoginPreparation.app/Contents/MacOS/ButlerLoginPreparation'))).toBe(true);
 expect(readFileSync(join(root,'.local/private-state.keep'),'utf8')).toBe('USER DATA');
 if(process.platform==='darwin')expect(existsSync(join(root,'dist/server/native/ButlerCredentialVault'))).toBe(true);
 if(process.platform==='darwin')expect(existsSync(join(root,'dist/server/native/ButlerMailVault'))).toBe(true);
 const inspect=(path:string)=>{for(const entry of readdirSync(path,{withFileTypes:true})){const item=join(path,entry.name);if(entry.isDirectory())inspect(item);else expect(readFileSync(item).includes(Buffer.from('PRIVATE_RUNTIME_CANARY')),item).toBe(false);}};
 inspect(join(root,'dist'));
 for(const name of ['credentials.json','credential-usage.sqlite','workspace.sqlite','computer-enrollment.json'])expect(readFileSync(join(root,'.local/development',name),'utf8')).toBe('PRIVATE_RUNTIME_CANARY:'+name);
},80000);
it('preserves the previous server output when the replacement compiler fails',()=>{
 const root=fixture(true);
 const result=spawnSync(process.execPath,[join(root,'scripts/build-release.mjs'),'development'],{cwd:root,encoding:'utf8',timeout:20000});
 expect(result.status).not.toBe(0);
 expect(readFileSync(join(root,'dist/server/shared/development-policy.js'),'utf8')).toBe('OLD FULL DEVELOPMENT RULES');
 expect(existsSync(join(root,'dist/server/server/index.js'))).toBe(false);
 expect(readFileSync(join(root,'.local/private-state.keep'),'utf8')).toBe('USER DATA');
 expect(readdirSync(join(root,'.local')).sort()).toEqual(['development','private-state.keep']);
},30000);
