import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';import {createHash} from 'node:crypto';
import {brainSourceHash,stageBrainInference} from './build-brain-inference.mjs';
test('packages the verified native artifact and rejects changed binaries or sources',()=>{
 const root=mkdtempSync(join(tmpdir(),'brain-build-'));
 try{
  const src=join(root,'native/brain-inference');mkdirSync(join(src,'src'),{recursive:true});for(const name of ['src/main.rs','src/lib.rs','Cargo.lock'])writeFileSync(join(src,name),name);
  const build=join(root,'build'),out=join(root,'out');assert.equal(stageBrainInference(root,out,build),false);mkdirSync(join(build,'target/debug'),{recursive:true});
  const name='cloustra-native-inference'+(process.platform==='win32'?'.exe':''),bytes=Buffer.from('fixture');writeFileSync(join(build,'target/debug',name),bytes);
  const info={version:1,sourceRevision:'4f093f2748667f3b0e6a07e3d4055121cbd3ce64',sourceHash:brainSourceHash(root),platform:process.platform,arch:process.arch,sha256:createHash('sha256').update(bytes).digest('hex')};
  writeFileSync(join(build,'build-info.json'),JSON.stringify(info));for(const name of ['LICENSE','NOTICE'])writeFileSync(join(build,name),name);
  assert.equal(stageBrainInference(root,out,build),true);assert.deepEqual(readFileSync(join(out,'server/brain-inference',name)),bytes);
  writeFileSync(join(build,'target/debug',name),'changed');assert.throws(()=>stageBrainInference(root,out,build),/checksum/);
  writeFileSync(join(build,'target/debug',name),bytes);writeFileSync(join(src,'src/main.rs'),'changed');assert.throws(()=>stageBrainInference(root,out,build),/source\/platform/);
 }finally{rmSync(root,{recursive:true,force:true});}
});
