import {it,expect} from 'vitest';
import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {ensureSparkle} from '../scripts/sparkle-runtime.mjs';
import {buildSparkleBridge} from '../scripts/build-sparkle-bridge.mjs';

it.skipIf(process.platform!=='darwin')('loads the signed updater in a relocated bundle and keeps controls on the main thread',()=>{
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'cloustra-sparkle-')));
 try{
  const root=resolve('.'),sparkle=ensureSparkle(root),bundle=join(dir,'Cloustra 测试.app');
  const frameworks=join(bundle,'Contents/Frameworks'),resources=join(bundle,'Contents/Resources');
  const executable=join(bundle,'Contents/MacOS/MacButler'),addon=join(resources,'cloustra-sparkle.node');
  for(const child of ['Contents/MacOS','Contents/Frameworks','Contents/Resources/app/runtime/bin'])mkdirSync(join(bundle,child),{recursive:true});
  execFileSync('/usr/bin/ditto',[sparkle,join(frameworks,'Sparkle.framework')]);
  // The real Node executable gives Bundle.main an isolated identity and an
  // event loop without launching Electron, displaying UI or contacting a host.
  copyFileSync(process.execPath,executable);
  copyFileSync(process.execPath,join(resources,'app/runtime/bin/node'));
  const writeInfo=signedFeed=>writeFileSync(join(bundle,'Contents/Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>org.example.cloustra.sparkle-test</string>
<key>CFBundleExecutable</key><string>MacButler</string>
<key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1.0.0</string>
<key>SUPublicEDKey</key><string>${Buffer.alloc(32,1).toString('base64')}</string>
<key>SURequireSignedFeed</key><${signedFeed}/><key>SUVerifyUpdateBeforeExtraction</key><true/>
<key>SUSignedFeedFailureExpirationInterval</key><integer>0</integer>
</dict></plist>`);
  buildSparkleBridge({root,bundle,sparkle,arch:process.arch});
  execFileSync('/usr/bin/codesign',['--verify','--strict',addon]);
  expect(execFileSync('/usr/bin/otool',['-L',addon],{encoding:'utf8'})).toContain('@rpath/Sparkle.framework/');
  expect(execFileSync('/usr/bin/otool',['-l',addon],{encoding:'utf8'})).toContain('@loader_path/../Frameworks');
  const run=script=>execFileSync(executable,['-e',`
    const assert=require('node:assert/strict');
    const bridge=require(process.argv[1]);
    const args=[process.argv[2],process.argv[3],()=>{}];
    ${script}`,addon,join(resources,'app'),join(dir,'isolated data')],{timeout:10000,env:{...process.env,HOME:dir}});
  writeInfo(false);
  run('assert.equal(bridge.initialize(...args),false)');
  writeInfo(true);
  run(`
    assert.equal(bridge.canQuit(),true);
    assert.equal(bridge.check(),false);
    assert.equal(bridge.initialize(...args.slice(0,2),null),false);
    assert.equal(bridge.initialize(args[0],'relative',args[2]),false);
    assert.equal(bridge.initialize(args[0],args[1]+'\\0suffix',args[2]),false);
    assert.equal(bridge.initialize('/tmp',args[1],args[2]),false);
    assert.equal(bridge.initialize(...args),true);
    assert.equal(bridge.isRecovering(),false);
    assert.equal(bridge.check(),false);
    assert.equal(bridge.hostReady(),true);
    assert.equal(bridge.hostReady(),true);
    assert.equal(bridge.initialize(...args),false);
    assert.equal(bridge.setLanguage('en'),true);
    assert.equal(bridge.setLanguage('zh-CN'),true);
    assert.equal(bridge.canQuit(),true);
    const {Worker}=require('node:worker_threads');
    new Worker(\`
      const assert=require('node:assert/strict');
      const bridge=require(require('node:worker_threads').workerData);
      assert.equal(bridge.initialize('/tmp','/tmp',()=>{}),false);
      assert.equal(bridge.hostReady(),false);
      assert.equal(bridge.check(),false);
      assert.equal(bridge.canQuit(),false);
    \`,{eval:true,workerData:process.argv[1]});
  `);
 }finally{rmSync(dir,{recursive:true,force:true});}
},90000);

it.skipIf(process.platform!=='darwin')('handles both languages, guards repeated quits and waits for the previous installer to commit',()=>{
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'cloustra-sparkle-quit-')));
 try{
  const probe=join(dir,'probe'),source=join(dir,'main.swift'),frameworks=resolve(ensureSparkle(resolve('.')),'..');
  // Only the external runner exists. Starting from the new payload instead
  // would fail, as would releasing the host before the old runner commits.
  const id='12345678-1111-2222-3333-444444444444';
  const runner=join(dir,'state Updates',id,'runner');
  mkdirSync(runner,{recursive:true,mode:0o700});
  copyFileSync(process.execPath,join(runner,'node'));
  for(const file of ['desktop-update-lib.mjs','desktop-update-agent.mjs'])writeFileSync(join(runner,file),'',{mode:0o600});
  writeFileSync(join(runner,'desktop-update.mjs'),`
    import {readFileSync,writeFileSync} from 'node:fs';
    import {join} from 'node:path';
    const [action,dataDir]=process.argv.slice(2);
    const file=join(dataDir+' Updates','active.json'),tx=JSON.parse(readFileSync(file,'utf8'));
    if(action!=='watch'||tx.dataDir!==dataDir||tx.phase!=='validating')process.exit(1);
    writeFileSync(file,JSON.stringify({...tx,phase:'committed'}));
  `,{mode:0o600});
  writeFileSync(source,`import AppKit
import Sparkle
let fixture = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let data = fixture.appendingPathComponent("state", isDirectory: true)
let file = fixture.appendingPathComponent("state Updates/active.json")
let tx: [String: Any] = ["format": 1, "channel": "stable", "port": 4317, "phase": "validating", "id": "${id}",
    "dataDir": data.path, "appPath": Bundle.main.bundleURL.path, "projectRoot": fixture.path]
try JSONSerialization.data(withJSONObject: tx).write(to: file)
try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
var resumed = false
let delegate = DesktopUpdater(project: fixture, data: data, portable: true,
    notice: { _,_ in fatalError("Recovery failed") }, reload: { resumed = true })
assert(delegate.isRecovering && !resumed && !delegate.hostReady() && !delegate.canCheckUpdates)
let driver = SPUStandardUserDriver(hostBundle: Bundle.main, delegate: nil)
let sparkle = SPUUpdater(hostBundle: Bundle.main, applicationBundle: Bundle.main, userDriver: driver, delegate: nil)
let item = SUAppcastItem(dictionary: ["title": "fixture", "enclosure": ["url": "https://example.com/Mac.dmg", "sparkle:version": "1.0.3", "length": "1"]])!
for chinese in [true, false] {
    delegate.chinese = chinese
    do {
        try delegate.updater(sparkle, mayPerform: .updates)
        fatalError("No update authorization was provided")
    } catch {
        assert(error.localizedDescription.contains(chinese ? "更新授权" : "Update access"))
    }
}
assert(delegate.terminationReply == .terminateNow)
delegate.updater(sparkle, willExtractUpdate: item)
delegate.updater(sparkle, didExtractUpdate: item)
assert(delegate.updater(sparkle, willInstallUpdateOnQuit: item, immediateInstallationBlock: { fatalError("Unprepared installation") }))
assert(delegate.terminationReply == .terminateCancel)
assert(delegate.terminationReply == .terminateCancel)
delegate.updater(sparkle, didAbortWithError: NSError(domain: "fixture", code: 1))
let deadline = Date().addingTimeInterval(6)
while !resumed && Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
assert(resumed && !delegate.isRecovering)
assert(!delegate.canCheckUpdates && delegate.hostReady() && delegate.canCheckUpdates)
assert(delegate.terminationReply == .terminateNow)
`);
  execFileSync('/usr/bin/xcrun',['swiftc',source,'native/mac-updater/Bridge.swift','native/DesktopUpdater.swift',
   '-F',frameworks,'-framework','Sparkle','-framework','AppKit','-Xlinker','-rpath','-Xlinker',frameworks,'-o',probe],{timeout:60000});
  execFileSync(probe,[dir],{timeout:10000,env:{...process.env,HOME:dir}});
 }finally{rmSync(dir,{recursive:true,force:true});}
},90000);
