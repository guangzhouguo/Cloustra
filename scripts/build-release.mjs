import {stageDocumentEngine} from './stage-document-engine.mjs';
import {buildMeetingOutline} from './build-meeting-outline.mjs';
import {buildSpaceFileIO} from './build-space-file-io.mjs';
import {assertBrainCapabilitiesPreserved} from '../native/desktop/updates/brain-capabilities.mjs';
import {stageBrainInference} from './build-brain-inference.mjs';
import {buildOptions,stageEdition} from './codex-edition.mjs';
import {copyFileSync,cpSync,chmodSync} from 'node:fs';
import {buildMailVault} from './build-mail-vault.mjs';
import {buildCredentialVault} from './build-credential-vault.mjs';
import {buildHostScreen} from './build-host-screen.mjs';
import {spawnSync} from 'node:child_process';
import {closeSync,constants,lstatSync,mkdirSync,mkdtempSync,openSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRelease,sealDirectory,assertDevelopmentWorkspace,recordFrontendCompatibility} from './release-lib.mjs';
const root=dirname(dirname(fileURLToPath(import.meta.url)));
let serverStage;
try{
 const args=process.argv.slice(2),channel=args.shift()??'development';
 const options=buildOptions(args);
 const release=createRelease(root,channel,options.tag);
 if(channel==='development')assertDevelopmentWorkspace(root);
 if(process.platform==='win32'){
  (await import('./prepare-windows-dependencies.mjs')).prepareWindowsDependencies(root);
  await (await import('./bootstrap-windows.mjs')).ensureWindowsDocuments();
 }
 const env={...process.env,BUTLER_BUILD_RELEASE:JSON.stringify(release)};
 mkdirSync(join(root,'.local'),{recursive:true});
 // tsc retains files whose sources were removed. Compile a fresh server tree
 // so obsolete modules cannot be sealed and carried into a release package.
 serverStage=mkdtempSync(join(root,'.local','server-build-'));
 for(const [command,params] of [['vite',['build']],['vite',['build','--config','vite.office.config.ts']],['tsc',['-p','tsconfig.server.json','--outDir',serverStage]]]){
  const tool=command==='vite'?'vite/bin/vite.js':'typescript/bin/tsc';
  const result=process.platform==='win32'
   ?spawnSync(process.execPath,[join(root,'node_modules',tool),...params],{cwd:root,env,stdio:'inherit',windowsHide:true})
   :spawnSync(join(root,'node_modules/.bin',command),params,{cwd:root,env,stdio:'inherit'});
  if(result.error)throw result.error;if(result.status!==0)throw Error(`${command} build failed`);
 }
 if(process.platform==='darwin'){
  const voiceHelper=join(serverStage,'server/copilot/copilot-transcribe');
  mkdirSync(dirname(voiceHelper),{recursive:true});
  const voiceBuild=spawnSync('/usr/bin/swiftc',['-parse-as-library','-O',join(root,'src/server/copilot/transcribe.swift'),'-o',voiceHelper],{stdio:'inherit'});
  if(voiceBuild.status!==0)throw Error('小舱语音组件构建失败');
  const helper=join(serverStage,'server/room-coordinator/room-embedding');
  mkdirSync(dirname(helper),{recursive:true});
  const build=spawnSync('/usr/bin/swiftc',['-O',join(root,'src/server/room-coordinator/embedding.swift'),'-o',helper],{stdio:'inherit'});
  if(build.status!==0)throw Error('Could not build local room sentence encoder');
 }
 buildHostScreen(root,serverStage);
 buildMeetingOutline(root,serverStage);
 buildCredentialVault(root,serverStage);
 if(process.platform==='win32')(await import('./build-windows-owned-process.mjs')).buildWindowsOwnedProcess(root,serverStage);
 buildMailVault(root,serverStage);
 stageBrainInference(root,serverStage);
 const edition=await stageEdition(root,serverStage,options);
 if(options.previous)assertBrainCapabilitiesPreserved(options.previous,serverStage);
 assertBrainCapabilitiesPreserved(join(root,'dist/server'),serverStage,join(root,'.local',channel));
 await buildSpaceFileIO();
 if(['darwin','linux'].includes(process.platform)){const target=join(serverStage,'server/web-spaces/space-file-io');mkdirSync(dirname(target),{recursive:true});copyFileSync(join(root,'native/desktop/generated/space-file-io'),target);chmodSync(target,0o755);}
 // Stage the standalone FlyAI CLI inside the sealed server. No npm install
 // or global executable is needed when an existing desktop receives an update.
 const flyai=join(root,'node_modules/@fly-ai/flyai-cli');
 const cli=join(flyai,'dist/flyai-bundle.cjs');
 if(!lstatSync(cli).isFile()||JSON.parse(readFileSync(join(flyai,'package.json'),'utf8')).version!==
    JSON.parse(readFileSync(join(root,'package.json'),'utf8')).devDependencies['@fly-ai/flyai-cli'])throw Error('Unexpected FlyAI CLI version');
 mkdirSync(join(serverStage,'server/travel'),{recursive:true});
 copyFileSync(cli,join(serverStage,'server/travel/flyai-bundle.cjs'));
 // Separate server identity survives replacing only the frontend directory.
 // Keep historical policy bytes available alongside the new fixed package.
 // Versioned local evaluators are executable source, included in the sealed release.
 for(const name of ['quality','routing','receipt-projection','receipt-reference']){const out=join(serverStage,'server/orchestration/economics');mkdirSync(out,{recursive:true});writeFileSync(join(out,name+'.mjs'),readFileSync(join(root,'src/server/orchestration/economics',name+'.mjs')));}
 // Preserve upstream attribution with emitted server code, including server-only distributions.
 for(const name of ['LICENSE','manifest.json']){const path='server/orchestration/superagent/upstream';mkdirSync(join(serverStage,path),{recursive:true});writeFileSync(join(serverStage,path,name),readFileSync(join(root,'src',path,name)));}
 // The native DSH bundle is JavaScript loaded by Cordis, not emitted by tsc.
 for(const name of ['index.js','index.d.ts','file-tools.js','file-tools.d.ts','package.json','cordis.patch.yml']){
  const path='server/orchestration/dsh-butler-plugin';
  const source=join(root,'src',path,name);
  if(!lstatSync(source).isFile()||lstatSync(source).isSymbolicLink())throw Error('Invalid DSH plugin source');
  mkdirSync(join(serverStage,path),{recursive:true});writeFileSync(join(serverStage,path,name),readFileSync(source));
 }
 // All versions enter the sealed server inventory; no global skill lookup.
 for(const name of ['multi-agent-lead','multi-agent-lead-v2','multi-agent-lead-v3','multi-agent-lead-v4','cloustra-travel']){
  const skillSource=join(root,'skills',name,'SKILL.md');
  for(const path of [join(root,'skills'),join(root,'skills',name),skillSource]){
   if(lstatSync(path).isSymbolicLink())throw Error('Lead skill source must not be a symlink');
  }
  const skillStat=lstatSync(skillSource);
  if(!skillStat.isFile()||skillStat.size===0||skillStat.size>24*1024)throw Error('Lead skill source size is invalid');
  const skillBytes=readFileSync(skillSource);
  const skillText=new TextDecoder('utf-8',{fatal:true}).decode(skillBytes);
  if(skillText.includes('\0'))throw Error('Lead skill source encoding is invalid');
  const skillDirectory=join(serverStage,'server/orchestration/skills',name);
  for(const part of ['','server','server/orchestration','server/orchestration/skills',`server/orchestration/skills/${name}`]){
   try{if(lstatSync(join(serverStage,part)).isSymbolicLink())throw Error('Lead skill destination must not be a symlink');}
   catch(error){if(error.code!=='ENOENT')throw error;}
  }
  mkdirSync(skillDirectory,{recursive:true});
  const skillFd=openSync(join(skillDirectory,'SKILL.md'),constants.O_WRONLY|constants.O_CREAT|constants.O_TRUNC|constants.O_NOFOLLOW,0o644);
  try{writeFileSync(skillFd,skillBytes);}finally{closeSync(skillFd);}
 }
 // The macOS launcher and its verifier must travel in the same signed update.
 mkdirSync(join(serverStage,'shared'),{recursive:true});
 for(const helper of ['private-files.mjs','desktop-update-work.mjs'])copyFileSync(join(root,'src/shared',helper),join(serverStage,'shared',helper));
 // The signed development delta replaces dist/server, while the host keeps its own source checkout.
 const documentWorkers=join(serverStage,'document-workers');
 mkdirSync(documentWorkers,{recursive:true});
 for(const worker of ['uw-document-worker.py','uw-office-worker.py','pdf-preview-worker.py','paint-patch.py','paint_layered.py']){
  copyFileSync(join(root,'scripts',worker),join(documentWorkers,worker));
 }
 stageDocumentEngine(documentWorkers,channel);
 const connection=join(serverStage,'codex-connection');
 // Keep the retired bridge in source only. TypeScript includes type-only dependencies.
 for(const name of ['codex-bridge.js','codex-runtime-discovery.js'])rmSync(join(serverStage,'server',name),{force:true});
 cpSync(join(root,'src/shared/private-files.mjs'),join(connection,'src/shared/private-files.mjs'));
 if(channel==='development'&&process.platform==='win32'){
  for(const dest of [join(serverStage,'shared'),join(connection,'src/shared')]){
   copyFileSync(join(root,'src/shared/windows-private-acl.cjs'),join(dest,'windows-private-acl.cjs'));
  }
 }
 for(const name of ['host-setup.mjs','codex-connection-paths.mjs','codex-discovery.mjs']){
  cpSync(join(root,'scripts',name),join(connection,'scripts',name));
 }
 // Desktop update transactions exchange the signed client, server and shell roots.
 cpSync(join(root,'dist/chrome-extension'),join(serverStage,'chrome-extension'),{recursive:true});
 writeFileSync(join(serverStage,'release-info.json'),JSON.stringify(release,null,2)+'\n');
 if(channel==='development'){
  const {buildServerEntry}=await import('./build-server-entry.mjs');
  console.log('Development server entry modules:',await buildServerEntry(serverStage));
 }
 recordFrontendCompatibility(join(root,'dist/client'),serverStage);
 sealDirectory(join(root,'dist/client'));sealDirectory(serverStage);
 rmSync(join(root,'dist/server'),{recursive:true,force:true});
 renameSync(serverStage,join(root,'dist/server'));
 console.log(`${release.channel} / ${edition}: ${release.version} (${release.buildId})`);
}catch(error){console.error(error.message);process.exitCode=1;}
finally{if(serverStage)rmSync(serverStage,{recursive:true,force:true});}
