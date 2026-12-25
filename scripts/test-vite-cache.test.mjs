import {test} from 'vitest';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,existsSync,writeFileSync,symlinkSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {pruneTestViteCache} from './test-vite-cache.mjs';
const dead=2147483647;
function fixture(){const root=mkdtempSync(join(tmpdir(),'cloustra-cache-'));const cache=join(root,'.local/test-vite-cache');mkdirSync(cache,{recursive:true});return{root,cache,cleanup:()=>rmSync(root,{recursive:true,force:true})};}
test('removes only abandoned owned PID-UUID directories and respects the bound',()=>{
 const f=fixture();try{
  const expired=Array.from({length:3},()=>join(f.cache,`${dead}-${randomUUID()}`));for(const dir of expired){mkdirSync(dir);writeFileSync(join(dir,'cache'),'regenerable');}
  const active=join(f.cache,`${process.pid}-${randomUUID()}`),unknown=join(f.cache,'user-data'),linked=join(f.cache,`${dead}-${randomUUID()}`);mkdirSync(active);mkdirSync(unknown);writeFileSync(join(unknown,'keep'),'keep');symlinkSync(unknown,linked);
  assert.equal(pruneTestViteCache(f.root,{limit:2}),2);assert.equal(expired.filter(existsSync).length,1);
  assert.ok(existsSync(active));assert.ok(existsSync(linked));assert.ok(existsSync(join(unknown,'keep')));
  assert.equal(pruneTestViteCache(f.root),1);
 }finally{f.cleanup();}
});
test('never follows a linked cache root or .local directory',()=>{
 for(const parent of ['.local','.local/test-vite-cache']){
  const root=mkdtempSync(join(tmpdir(),'cloustra-cache-link-'));try{
   const external=join(root,'external');mkdirSync(external);const data=join(external,`${dead}-${randomUUID()}`);mkdirSync(data);mkdirSync(join(root,'.local'),{recursive:true});if(parent==='.local')rmSync(join(root,'.local'),{recursive:true});symlinkSync(external,join(root,parent));
   assert.equal(pruneTestViteCache(root),0);assert.ok(existsSync(data));
  }finally{rmSync(root,{recursive:true,force:true});}
 }
});
test('missing cache and invalid limits are harmless',()=>{const f=fixture();try{rmSync(f.cache,{recursive:true});assert.equal(pruneTestViteCache(f.root),0);assert.equal(pruneTestViteCache(f.root,{limit:0}),0);}finally{f.cleanup();}});
