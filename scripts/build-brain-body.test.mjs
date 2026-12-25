import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {bodySourceHash,stageBrainBody} from './build-brain-body.mjs';
import {bodyRevision} from './prepare-brain-body.mjs';

test('cannot package a missing, changed or foreign-platform owner body',()=>{
 const root=mkdtempSync(join(tmpdir(),'owner-body-build-'));
 try{
  for(const file of ['native/brain-body/source_guard.rs','native/brain-body/source_stop.rs','scripts/prepare-brain-body.mjs','scripts/build-brain-body.mjs']){mkdirSync(dirname(join(root,file)),{recursive:true});writeFileSync(join(root,file),file);}
  const build=join(root,'build'),out=join(root,'out');mkdirSync(build);
  assert.equal(stageBrainBody(root,out,build),false);
  const name='cloustra-codex-body'+(process.platform==='win32'?'.exe':''),bytes=Buffer.from('guarded fixture');writeFileSync(join(build,name),bytes);
  for(const file of ['LICENSE','NOTICE'])writeFileSync(join(build,file),file);
  const helper='codex-code-mode-host'+(process.platform==='win32'?'.exe':''),helperBytes=Buffer.from('original code mode host');writeFileSync(join(build,helper),helperBytes);
  const metadata=join(build,'body-build-info.json'),info={version:1,sourceRevision:bodyRevision,sourceHash:bodySourceHash(root),platform:process.platform,arch:process.arch,helperSha256:createHash('sha256').update(helperBytes).digest('hex'),sha256:createHash('sha256').update(bytes).digest('hex')};
  writeFileSync(metadata,JSON.stringify(info));assert.equal(stageBrainBody(root,out,build),true);assert.deepEqual(readFileSync(join(out,'server/brain-inference',name)),bytes);
  assert.deepEqual(readFileSync(join(out,'server/brain-inference',helper)),helperBytes);
  writeFileSync(join(build,helper),'changed helper');assert.throws(()=>stageBrainBody(root,out,build),/checksum/);writeFileSync(join(build,helper),helperBytes);
  writeFileSync(join(build,name),'unguarded replacement');assert.throws(()=>stageBrainBody(root,out,build),/checksum/);
  writeFileSync(join(build,name),bytes);writeFileSync(metadata,JSON.stringify({...info,arch:'foreign'}));assert.throws(()=>stageBrainBody(root,out,build),/source\/platform/);
  writeFileSync(metadata,JSON.stringify(info));writeFileSync(join(root,'scripts/prepare-brain-body.mjs'),'changed preparation');assert.throws(()=>stageBrainBody(root,out,build),/source\/platform/);
 }finally{rmSync(root,{recursive:true,force:true});}
});
