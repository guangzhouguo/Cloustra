import {it,expect} from 'vitest';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {sameHostPath,withinHostPath} from '../src/server/orchestration/host-path.js';
it.skipIf(process.platform!=='win32')('recognizes short aliases and case changes before a child directory is created',()=>{
 const short=mkdtempSync(join(tmpdir(),'cloustra-path-')),long=realpathSync.native(short);
 try{
  expect(sameHostPath(short,long.toUpperCase())).toBe(true);
  expect(withinHostPath(long,join(short,'not-created','nested'))).toBe(true);
  expect(withinHostPath(long,short+'-sibling')).toBe(false);
 }finally{rmSync(short,{recursive:true,force:true});}
});
