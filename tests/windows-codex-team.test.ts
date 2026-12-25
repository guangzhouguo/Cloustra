import {expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,symlinkSync,linkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {privateTemp,shareFixtureDirectory} from './helpers/private-temp';
import {privatePath} from '../src/shared/private-files.mjs';
import {CodexTeamService,type TeamPorts} from '../src/server/codex-team/service';
import {PublicData} from '../src/server/codex-team/public-data';

const ports:TeamPorts={baseline:async()=>'',dshReady:async()=>false,execute:async()=>'',stopCodex:async()=>{}};
it.skipIf(process.platform!=='win32')('creates private team storage and refuses existing shared directories and database aliases',async()=>{
 const root=privateTemp(join(tmpdir(),'windows-team-'));
 try{
  const fresh=join(root,'new'),service=new CodexTeamService(fresh,ports);
  try{expect(privatePath(fresh)).toBe(true);expect(privatePath(join(fresh,'teams.sqlite'))).toBe(true);}finally{await service.close();}
  const shared=join(root,'shared');mkdirSync(shared);shareFixtureDirectory(shared);
  expect(()=>new CodexTeamService(shared,ports)).toThrow('私有权限');expect(privatePath(shared)).toBe(false);
  const fileDir=join(root,'shared-db');mkdirSync(fileDir);const file=join(fileDir,'teams.sqlite');writeFileSync(file,'');shareFixtureDirectory(file);
  expect(()=>new CodexTeamService(fileDir,ports)).toThrow('文件权限');
  const aliases=join(root,'alias-db');mkdirSync(aliases);const original=join(root,'original');writeFileSync(original,'');linkSync(original,join(aliases,'teams.sqlite'));
  expect(()=>new CodexTeamService(aliases,ports)).toThrow('文件权限');
 }finally{rmSync(root,{recursive:true,force:true});}
});

it.skipIf(process.platform!=='win32')('certifies native Windows output paths while rejecting junctions and parent junctions',async()=>{
 // Preserve the usual Windows TEMP 8.3 alias to cover paths coming from callers.
 const root=mkdtempSync(join(tmpdir(),'windows-team-output-')),cwd=join(root,'worker');mkdirSync(cwd);mkdirSync(join(cwd,'nested'));
 const spec={segments:['sample'],fields:['date','value']},report={status:'done' as const,result:'verified',evidence:'fixture'};
 const store=new PublicData(join(root,'receipts'),async url=>({url,html:'<div class="row"><b class="date">2026-11-04</b><i class="value">4</i></div>'}));
 try{
  await store.capture('sample',spec,{url:'https://example.invalid/',segment:'sample',row:'.row',fields:[{name:'date',selector:'.date'},{name:'value',selector:'.value'}]},new AbortController().signal);
  expect(store.certify('sample',spec,report,cwd.toUpperCase()).counts.sample).toBe(1);
  expect(privatePath(join(root,'receipts','sample'))).toBe(true);
  const alias=join(root,'junction');symlinkSync(cwd,alias,'junction');
  expect(()=>store.certify('sample',spec,report,alias)).toThrow('产物目录');
  expect(()=>store.certify('sample',spec,report,join(alias,'nested'))).toThrow('产物目录');
 }finally{rmSync(root,{recursive:true,force:true});}
});
