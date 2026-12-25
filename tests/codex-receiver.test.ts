import {it,expect} from 'vitest';
import {join} from 'node:path';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
// @ts-ignore The release tooling runs under Node.
import {receiverAssets,stageCodexReceiver} from '../scripts/stage-codex-receiver.mjs';

it.each([
 ['linux','x64','x86_64-unknown-linux-musl'],
 ['linux','arm64','aarch64-unknown-linux-musl'],
 ['win32','x64','x86_64-pc-windows-msvc.exe'],
 ['win32','arm64','aarch64-pc-windows-msvc.exe'],
 ['darwin','x64','x86_64-apple-darwin'],
 ['darwin','arm64','aarch64-apple-darwin'],
])('selects the matching receiver and helper for %s %s',(platform,arch,target)=>{
 const assets=receiverAssets(platform,arch);
 expect(assets.map((a:{name:string})=>a.name)).toEqual(['codex-app-server-'+target+'.tar.gz','codex-code-mode-host-'+target+'.tar.gz','LICENSE','NOTICE']);
 for(const a of assets)expect(a.sha256).toMatch(/^[a-f0-9]{64}$/);
});
it('does not trust a corrupt cache entry or choose a binary for a different target',()=>{
 const root=mkdtempSync(join(tmpdir(),'receiver-'));
 try{
  const cache=join(root,'.local/codex-body-downloads');
  mkdirSync(cache,{recursive:true});
  const [first]=receiverAssets(process.platform,process.arch);
  writeFileSync(join(cache,first.name),'wrong file');
  expect(()=>stageCodexReceiver(root,join(root,'output'))).toThrow(/checksum/);
  expect(()=>receiverAssets('linux','unknown')).toThrow(/Unsupported/);
 }finally{rmSync(root,{recursive:true,force:true});}
});
