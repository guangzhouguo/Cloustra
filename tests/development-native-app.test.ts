import {expect,it} from 'vitest';
import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
// @ts-ignore Same launcher used by npm run app:open
import {findDevelopmentApp} from '../scripts/open-development-app.mjs';

it('only opens the matching unified macOS development app',()=>{
 const root=mkdtempSync(join(tmpdir(),'cloustra opener '));
 try{
  const name='云舱 Cloustra·开发版';
  const local=join(root,'.local',name+'.app');
  const packaged=join(root,'.local/desktop-build',name+'-darwin-arm64',name+'.app');
  const open=()=>findDevelopmentApp(root,{platform:'darwin',arch:'arm64'}).directory;
  function create(path:string,source:string){
   mkdirSync(join(path,'Contents/MacOS'),{recursive:true});
   mkdirSync(join(path,'Contents/Resources'),{recursive:true});
   writeFileSync(join(path,'Contents/MacOS/Butler Browser Dev'),'fixture',{mode:0o700});
   writeFileSync(join(path,'Contents/Resources/cloustra-host.json'),JSON.stringify({root:source,node:process.execPath}));
  }
  expect(open).toThrow(/app:development/);
  create(local,root);expect(open()).toBe(local);
  create(packaged,root+'-other');expect(open).toThrow(/绑定/);
  create(packaged,root);expect(open()).toBe(packaged);
 }finally{rmSync(root,{recursive:true,force:true});}
});

it('has no second Mac desktop implementation or legacy packaging entry point',()=>{
 for(const path of ['native/MacButler.swift','scripts/build-app.sh','scripts/open-app.sh'])expect(existsSync(path),path).toBe(false);
});

it('uses only the installed Mac channel, signed feeds, and a canonical HTTPS account gateway',async()=>{
 // @ts-ignore Packaging code runs on the release Mac.
 const {macDesktopSettings,macAccountOrigin}=await import('../scripts/package-mac-stable.mjs');
 const release={version:'1.2.243',tag:'v1.2.243',channel:'stable'};
 const key=Buffer.alloc(32).toString('base64'),origin='https://example.test';
 const product={product:{origin}};
 expect(macAccountOrigin([],null)).toBe('https://124.222.223.85');
 expect(macAccountOrigin([],product)).toBe(origin);
 expect(macAccountOrigin(['--account-origin='+origin],null)).toBe(origin);
 expect(macAccountOrigin(['--account-origin',origin],product)).toBe(origin);
 expect(()=>macAccountOrigin(['--account-origin','https://other.test'],product)).toThrow();
 expect(()=>macAccountOrigin(['--account-origin',origin,'--account-origin='+origin],null)).toThrow();
 const settings=macDesktopSettings(release,origin,key);
 expect(settings).toMatchObject({name:'Cloustra',appBundleId:'local.mac-butler.desktop',executableName:'MacButler',appVersion:release.version,
  extendInfo:{SUPublicEDKey:key,SURequireSignedFeed:true,SUVerifyUpdateBeforeExtraction:true,SUEnableAutomaticChecks:true,
   CFBundleURLTypes:[{CFBundleURLSchemes:['macbutler']}]}});
 for(const url of ['http://example.test','https://example.test/path','https://user@example.test','https://example.test?token=bad']){
  expect(()=>macDesktopSettings(release,url,key)).toThrow();
 }
 expect(()=>macDesktopSettings({...release,channel:'development'},origin,key)).toThrow();
 expect(()=>macDesktopSettings({...release,tag:'v0.0.0'},origin,key)).toThrow();
 expect(()=>macDesktopSettings(release,origin,'bad')).toThrow();
});

it.skipIf(process.platform!=='darwin')('keeps the pending development update handoff on the unified launcher',async()=>{
 // @ts-ignore Same launcher used by npm run app:open
 const {pendingDesktopRuntime}=await import('../scripts/open-development-app.mjs');
 const root=mkdtempSync(join(tmpdir(),'cloustra handoff '));
 try{
  const file=join(root,'.local','pending-desktop-runtime.json');
  expect(pendingDesktopRuntime(root)).toBeUndefined();
  mkdirSync(join(root,'.local'));
  const packagePath=join(root,'desktop.cloustra-update');
  writeFileSync(file,JSON.stringify({packagePath}),{mode:0o600});
  expect(pendingDesktopRuntime(root)).toBe(packagePath);
  writeFileSync(file,JSON.stringify({packagePath:'relative.cloustra-update'}));
  expect(()=>pendingDesktopRuntime(root)).toThrow();
 }finally{rmSync(root,{recursive:true,force:true});}
});
