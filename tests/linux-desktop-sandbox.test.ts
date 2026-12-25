import {afterEach,describe,expect,it} from 'vitest';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
// @ts-ignore Local desktop installation script.
import {prepareLinuxDesktopSandbox} from '../scripts/linux-desktop-sandbox.mjs';

const roots:string[]=[];
afterEach(()=>roots.splice(0).forEach(root=>rmSync(root,{recursive:true,force:true})));
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'云舱 sandbox '));roots.push(root);
 const app=join(root,'云舱 Cloustra·开发版');mkdirSync(app,{mode:0o700});
 const bundled=join(app,'chrome-sandbox');writeFileSync(bundled,'packaged helper',{mode:0o755});
 return {root,app,bundled};
}
// Only metadata is inspected; none of these binaries is executed by the tests.
const trustedHelper=['/opt/google/chrome/chrome-sandbox','/usr/lib/chromium/chrome-sandbox','/usr/bin/su'].find(path=>{
 try{const s=statSync(path);return s.isFile()&&s.uid===0&&!!(s.mode&0o4000)&&!(s.mode&0o022)&&!!(s.mode&0o001);}catch{return false;}
});
describe.skipIf(process.platform!=='linux')('Linux packaged sandbox preparation',()=>{
 it.skipIf(!trustedHelper)('backs up a conflicting helper again after repackaging, without changing the trusted helper',async()=>{
  const f=fixture(),environment={CHROME_DEVEL_SANDBOX:trustedHelper};
  const trustedBytes=readFileSync(trustedHelper!);
  const first=await prepareLinuxDesktopSandbox(f.app,{environment});
  expect(first.changed).toBe(true);expect(existsSync(f.bundled)).toBe(false);
  expect(readFileSync(first.backup,'utf8')).toBe('packaged helper');
  expect((await prepareLinuxDesktopSandbox(f.app,{environment})).changed).toBe(false);
  writeFileSync(f.bundled,'rebuilt helper',{mode:0o755});
  const second=await prepareLinuxDesktopSandbox(f.app,{environment});
  expect(second.changed).toBe(true);expect(second.backup).not.toBe(first.backup);
  expect(readFileSync(second.backup,'utf8')).toBe('rebuilt helper');
  expect(readFileSync(first.backup,'utf8')).toBe('packaged helper');
  expect(readFileSync(trustedHelper!)).toEqual(trustedBytes);
 });
 it('keeps the packaged helper when the explicit replacement is untrusted',async()=>{
  const f=fixture(),untrusted=join(f.root,'untrusted-helper');writeFileSync(untrusted,'untrusted',{mode:0o755});
  await expect(prepareLinuxDesktopSandbox(f.app,{environment:{CHROME_DEVEL_SANDBOX:untrusted}})).rejects.toThrow(/root/);
  expect(readFileSync(f.bundled,'utf8')).toBe('packaged helper');
 });
 it.skipIf(!trustedHelper)('rejects a redirected recovery directory before moving the packaged helper',async()=>{
  const f=fixture(),other=join(f.root,'other');mkdirSync(other,{mode:0o700});
  symlinkSync(other,join(f.app,'.cloustra-sandbox-backups'),'dir');
  await expect(prepareLinuxDesktopSandbox(f.app,{environment:{CHROME_DEVEL_SANDBOX:trustedHelper}})).rejects.toThrow(/恢复目录/);
  expect(readFileSync(f.bundled,'utf8')).toBe('packaged helper');
 });
 it('leaves other desktop platforms unchanged',async()=>{
  const f=fixture();expect((await prepareLinuxDesktopSandbox(f.app,{platform:'darwin',environment:{}})).changed).toBe(false);
  expect(readFileSync(f.bundled,'utf8')).toBe('packaged helper');
 });
});
