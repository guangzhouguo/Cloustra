import {expect,it} from 'vitest';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';import {spawnSync,execFile} from 'node:child_process';import {promisify} from 'node:util';import {createServer} from 'node:http';
it.skipIf(process.platform!=='darwin')('permits credentials only for the exact authenticated update origin and channel',()=>{
 const text=readFileSync('native/DesktopUpdater.swift','utf8').split('// MARK: Update controller')[0].replace('import Sparkle','');
 const root=mkdtempSync(join(tmpdir(),'desktop-update-swift-'));
 try{
  writeFileSync(join(root,'test.swift'),text+`
let origin=URL(string:"https://example.com")!
assert(DesktopUpdatePolicy.asset(URL(string:"https://example.com/api/hub/updates/stable/assets/Mac-1.0.3.dmg")!,origin:origin,channel:"stable"))
for value in ["https://evil.test/api/hub/updates/stable/assets/Mac.dmg","https://example.com/api/hub/updates/development/assets/Mac.dmg","https://example.com/api/hub/updates/stable/assets/../private","http://example.com/api/hub/updates/stable/assets/Mac.dmg","https://user:pass@example.com/api/hub/updates/stable/assets/Mac.dmg","https://example.com/api/hub/updates/stable/assets/Mac.dmg?token=x"] { assert(!DesktopUpdatePolicy.asset(URL(string:value)!,origin:origin,channel:"stable")) }
`);
  const r=spawnSync('/usr/bin/swift',[join(root,'test.swift')],{encoding:'utf8',timeout:60000});expect(r.status,r.stderr).toBe(0);
 }finally{rmSync(root,{recursive:true,force:true});}
});
it.skipIf(process.platform!=='darwin')('compiles the actual controller and exposes the required Sparkle lifecycle selectors',async()=>{
 // @ts-ignore Pinned framework build helper.
 const {ensureSparkle}=await import('../scripts/sparkle-runtime.mjs');
 const framework=ensureSparkle(resolve('.')),parent=resolve(framework,'..'),root=mkdtempSync(join(tmpdir(),'sparkle-delegates-'));
 try{
  writeFileSync(join(root,'main.swift'),`import AppKit\nimport Sparkle\nenum NativeBuild {static let port=4317;static let channel="stable"}\n`+readFileSync('native/DesktopUpdater.swift','utf8')+`
for name in ["feedURLStringForUpdater:","updater:mayPerformUpdateCheck:error:","updater:shouldProceedWithUpdate:updateCheck:error:","updater:willDownloadUpdate:withRequest:","updater:shouldPostponeRelaunchForUpdate:untilInvokingBlock:","updater:didAbortWithError:","updater:didExtractUpdate:","updater:willInstallUpdateOnQuit:immediateInstallationBlock:"] { assert(DesktopUpdater.instancesRespond(to:NSSelectorFromString(name)),name) }
let delegate = DesktopUpdater(project:URL(fileURLWithPath:"/fixture"),data:URL(fileURLWithPath:"/fixture/state"),portable:false,notice:{_,_ in},reload:{})
let driver=SPUStandardUserDriver(hostBundle:Bundle.main,delegate:nil)
let updater=SPUUpdater(hostBundle:Bundle.main,applicationBundle:Bundle.main,userDriver:driver,delegate:nil)
let item=SUAppcastItem(dictionary:["title":"fixture","enclosure":["url":"https://example.com/Mac.dmg","sparkle:version":"1.0.3","length":"1"]])!
assert(!delegate.installationRequiresPreparation)
delegate.updater(updater,didExtractUpdate:item)
assert(delegate.installationRequiresPreparation,"ready/dismiss/quit must be held before replacement")
assert(delegate.updater(updater,willInstallUpdateOnQuit:item,immediateInstallationBlock:{}))
assert(delegate.installationRequiresPreparation)
`);
  const binary=join(root,'probe'),r=spawnSync('/usr/bin/xcrun',['swiftc',join(root,'main.swift'),'-F',parent,'-framework','Sparkle','-framework','AppKit','-Xlinker','-rpath','-Xlinker',parent,'-o',binary],{encoding:'utf8',timeout:60000});expect(r.status,r.stderr).toBe(0);
  const executed=spawnSync(binary,[],{encoding:'utf8',timeout:10000});expect(executed.status,executed.stderr).toBe(0);
 }finally{rmSync(root,{recursive:true,force:true});}
},90000);
it('rejects changed framework archives before extraction',async()=>{
 // @ts-ignore Node build helper.
 const {verifySparkleArchive}=await import('../scripts/sparkle-runtime.mjs');
 const root=mkdtempSync(join(tmpdir(),'sparkle-tamper-'));
 try{writeFileSync(join(root,'bad.tar.xz'),'changed');expect(()=>verifySparkleArchive(join(root,'bad.tar.xz'))).toThrow(/checksum/i);}finally{rmSync(root,{recursive:true,force:true});}
});

it.skipIf(process.platform!=='darwin')('the native download session follows an asset redirect without forwarding hub authorization to another host',async()=>{
 const root=mkdtempSync(join(tmpdir(),'sparkle-direct-download-'));let checked=false;
 const server=createServer((req,res)=>{
  if(req.url==='/authorized'){expect(req.headers.authorization).toBe('Bearer update-only-fixture');res.writeHead(302,{Location:`http://127.0.0.1:${(server.address() as {port:number}).port}/archive`});res.end();}
  else{checked=true;expect(req.headers.authorization).toBeUndefined();res.end('verified fixture archive');}
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  writeFileSync(join(root,'download.swift'),`import Foundation
import Darwin
var request=URLRequest(url:URL(string:"http://localhost:${(server.address() as {port:number}).port}/authorized")!)
request.setValue("Bearer update-only-fixture",forHTTPHeaderField:"Authorization")
let session=URLSession(configuration:.default)
session.downloadTask(with:request) { file,response,error in
 guard error == nil,let file=file,let result=try? String(contentsOf:file,encoding:.utf8),result == "verified fixture archive",(response as? HTTPURLResponse)?.statusCode == 200 else { exit(1) }
 exit(0)
}.resume()
dispatchMain()
`);
  await promisify(execFile)('/usr/bin/swift',[join(root,'download.swift')],{timeout:60000});expect(checked).toBe(true);
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(root,{recursive:true,force:true});}
},65000);
