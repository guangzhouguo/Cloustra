import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {assertBrainCapabilitiesPreserved} from '../updates/brain-capabilities.mjs';
test('rejects an update that silently drops installed head or tool components',()=>{
 const root=mkdtempSync(join(tmpdir(),'cloustra-capabilities-'));
 try{
  const old=join(root,'old'),next=join(root,'next'),data=join(root,'data');
  for(const p of [old,next])mkdirSync(join(p,'server/brain-inference'),{recursive:true});
  assertBrainCapabilitiesPreserved(old,next,data);
  for(const name of ['cloustra-native-inference','cloustra-codex-body','codex-code-mode-host']){
   writeFileSync(join(old,'server/brain-inference',name),'binary');
   assert.throws(()=>assertBrainCapabilitiesPreserved(old,next,data),/missing required.*component/i);
   writeFileSync(join(next,'server/brain-inference',name),'replacement');chmodSync(join(next,'server/brain-inference',name),0o755);
   assertBrainCapabilitiesPreserved(old,next,data);
  }
  rmSync(join(next,'server/brain-inference/cloustra-native-inference'));
  rmSync(join(old,'server/brain-inference/cloustra-native-inference'));
  mkdirSync(join(data,'brain-inference'),{recursive:true});writeFileSync(join(data,'brain-inference/native-qualification.json'),'{}');
  assert.throws(()=>assertBrainCapabilitiesPreserved(old,next,data),/missing required.*component/i);
 }finally{rmSync(root,{recursive:true,force:true});}
});
