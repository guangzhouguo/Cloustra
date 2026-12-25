import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const migration=await import('../browser-migration.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return {};throw error;});
test('legacy browser sessions are reused only for the recorded home, even after tab metadata changes',async()=>{
 assert.equal(typeof migration.usesLegacyRemoteSession,'function');
 const profile=await mkdtemp(join(tmpdir(),'cloustra-legacy-browser-'));
 const a={id:'https://a.example/',url:'https://a.example/',name:'A'},b={id:'https://b.example/',url:'https://b.example/',name:'B'};
 try{
  assert.equal(await migration.usesLegacyRemoteSession(profile,a),false);
  await writeFile(join(profile,'tabs.json'),JSON.stringify({tabs:[{home:true,url:'https://a.example/?app=codex'}]}));
  assert.equal(await migration.usesLegacyRemoteSession(profile,b),false);
  assert.equal(await migration.usesLegacyRemoteSession(profile,a),true);
  await writeFile(join(profile,'tabs.json'),JSON.stringify({version:2,tabs:[{home:true,url:'https://b.example/'}]}));
  assert.equal(await migration.usesLegacyRemoteSession(profile,a),true);
  assert.equal(await migration.usesLegacyRemoteSession(profile,b),false);
 }finally{await rm(profile,{recursive:true,force:true});}
});
