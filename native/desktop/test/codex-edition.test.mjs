import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes} from 'node:crypto';
import {cpSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {assertCoreOnlyUpdate,buildOptions,stageEdition} from '../../../scripts/codex-edition.mjs';
import {sealDirectory,verifyDirectory} from '../../../scripts/release-lib.mjs';
import {phoneBuild} from '../../../scripts/build-phone.mjs';
import {createDelta,inspectDelta,stageDelta} from '../updates/delta.mjs';
import {execFileSync} from 'node:child_process';
import {windowsCodexFiles,inventory,verifyWindowsUpdateStage} from '../windows-update/files.mjs';
import {writeWindowsArchives} from '../../../scripts/windows-update-package.mjs';

const sub='server/brain-inference/';
const suffix=process.platform==='win32'?'.exe':'';
const body='cloustra-codex-body'+suffix,helper='codex-code-mode-host'+suffix;
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'cloustra-edition-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 function roots(dir){
  mkdirSync(join(root,dir),{mode:0o700});
  const paths={};
  for(const key of ['server','client','shell']){
   const path=paths[key]=join(root,dir,key);
   if(dir==='destination')continue;
   mkdirSync(path,{recursive:true});
   writeFileSync(join(path,'entry.js'),dir);
  }
  return paths;
 }
 return {root,baseRoots:roots('dist'),targetRoots:roots('target'),destinationRoots:roots('destination')};
}
function legacyFull(server){
 const dir=join(server,sub);
 mkdirSync(dir,{recursive:true});
 function put(name,size){
  const data=randomBytes(size);
  writeFileSync(join(dir,name),data,{mode:0o755});
  return createHash('sha256').update(data).digest('hex');
 }
 const info={version:1,arch:process.arch,platform:process.platform,sha256:put(body,1024*1024),helperSha256:put(helper,1024)};
 writeFileSync(join(dir,'body-build-info.json'),JSON.stringify(info));
 for(const file of ['LICENSE','NOTICE'])writeFileSync(join(dir,'body-upstream-'+file),file);
 sealDirectory(server);
}
test('desktop flags are explicit and independent of stable tags',()=>{
 assert.equal(buildOptions([]).edition,undefined);
 assert.deepEqual(buildOptions(['--edition','full','--tag','v1.2.3']),{edition:'full',tag:'v1.2.3',previous:undefined});
 for(const args of [['--edition'],['--edition','full','--edition','lite'],['--edition','phone'],['--edition','lite','--update-from','a']])
  assert.throws(()=>buildOptions(args));
});
test('the phone builds use the workspace, never the sync-only Android utility or desktop payload',()=>{
 const android=phoneBuild('android',{WORKSPACE_URL:'https://example.org/'});
 assert.ok(android.args.includes(':workspace:assembleDevelopment'));
 assert.ok(android.args.includes('-PworkspaceUrl=https://example.org'));
 assert.throws(()=>phoneBuild('android',{WORKSPACE_URL:'http://example.org/'}));
 assert.ok(phoneBuild('ios').args.includes('ButlerMobile'));
 assert.throws(()=>phoneBuild('linux'));
});
for(const edition of ['lite','full'])test(edition+' keeps its engine across an actual signed core update',async t=>{
 const {root,baseRoots,targetRoots,destinationRoots}=fixture(t);
 if(edition==='full')legacyFull(baseRoots.server);
 else {
  assert.equal(await stageEdition(root,baseRoots.server,{}),'lite');
  sealDirectory(baseRoots.server);
 }
 assert.equal(await stageEdition(root,targetRoots.server,{}),edition);
 sealDirectory(targetRoots.server);
 assertCoreOnlyUpdate(baseRoots.server,targetRoots.server);
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const compatibility={electron:'45.0.0',nodeMajor:24,dependencies:{}};
 const metadata={version:'1.2.3',buildId:'build-new',channel:'development',compatibility,nativeHelperChanged:false};
 const buffer=await createDelta({baseRoots,targetRoots,privateKey,metadata});
 assert.ok(buffer.length<10000);
 const {changes}=inspectDelta(buffer,publicKey);
 assert.ok(changes.every(c=>!c.path.includes('codex-body')&&!c.path.includes('code-mode-host')));
 await stageDelta({baseRoots,destinationRoots,buffer,publicKey,expectedCompatibility:compatibility});
 const installed=verifyDirectory(destinationRoots.server);
 assert.equal(installed[sub+body],verifyDirectory(baseRoots.server)[sub+body]);
 assert.equal(JSON.parse(readFileSync(join(destinationRoots.server,sub,'receiver-edition.json'),'utf8')).edition,edition);
});
test('a mismatched or damaged update base cannot switch editions or silently replace binaries',async t=>{
 const {root,baseRoots,targetRoots}=fixture(t);
 legacyFull(baseRoots.server);
 await stageEdition(root,targetRoots.server,{edition:'lite'});
 sealDirectory(targetRoots.server);
 assert.throws(()=>assertCoreOnlyUpdate(baseRoots.server,targetRoots.server),/separate full installation/);
 writeFileSync(join(baseRoots.server,sub,helper),'unexpected');
 await assert.rejects(stageEdition(root,targetRoots.server,{previous:baseRoots.server}),/integrity/);
 sealDirectory(baseRoots.server);
 await assert.rejects(stageEdition(root,targetRoots.server,{previous:baseRoots.server}),/Invalid Codex/);
});

test('Windows core staging restores an exact Codex pair and rejects damaged, partial or downgraded installations',async t=>{
 const {root}=fixture(t),install=join(root,'installed');
 mkdirSync(dirname(join(install,windowsCodexFiles[0])),{recursive:true});
 for(const path of windowsCodexFiles)writeFileSync(join(install,path),randomBytes(64));
 writeFileSync(join(install,'app.exe'),'new');
 const files=await inventory(install);
 const stage=join(root,'core');
 if(['darwin','win32'].includes(process.platform)){
  const {updateArchive,archive}=writeWindowsArchives(install,root,'tar');
  assert.notEqual(updateArchive,archive);
  mkdirSync(stage);
  execFileSync('tar',['-xf',updateArchive,'-C',stage]);
  assert.equal((await inventory(stage)).length,1);
 }else{
  cpSync(install,stage,{recursive:true});
  for(const path of windowsCodexFiles)rmSync(join(stage,path));
 }
 await assert.rejects(verifyWindowsUpdateStage(install,stage,await inventory(stage)),/cannot remove/);
 await verifyWindowsUpdateStage(install,stage,files);
 assert.deepEqual(await inventory(stage),files);
 rmSync(join(stage,windowsCodexFiles[0]));
 await assert.rejects(verifyWindowsUpdateStage(install,stage,files),/Partial/);
 for(const file of windowsCodexFiles.slice(1))rmSync(join(stage,file));
 writeFileSync(join(install,windowsCodexFiles[0]),'tampered');
 await assert.rejects(verifyWindowsUpdateStage(install,stage,files),/SHA-256/);
});
