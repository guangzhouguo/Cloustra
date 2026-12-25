import {it,expect} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {spawnSync} from 'node:child_process';
import {MacHostScreen} from '../src/server/host-screen/native';

// Independent app identity is required for macOS to honor the helper's own TCC
// grant. A real LaunchServices fixture also verifies EOF-framed stdin transport.
it.skipIf(process.platform!=='darwin')('launches a separate app and delivers credentials through an ephemeral pipe, never argv or output',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'butler-screen-launch-fixture-')),app=join(dir,'Fixture.app'),exe=join(app,'Contents/MacOS/Fixture');
 try{
  mkdirSync(join(app,'Contents/MacOS'),{recursive:true});
  writeFileSync(join(app,'Contents/Info.plist'),`<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>test.macbutler.screen-transport</string><key>CFBundleExecutable</key><string>Fixture</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>`);
  const source=join(dir,'main.swift');writeFileSync(source,`import AppKit
let app = NSApplication.shared; app.setActivationPolicy(.prohibited)
guard CommandLine.arguments.count == 2, getppid() == 1 else { exit(10) }
if CommandLine.arguments[1] == "unlock" {
 let bytes = FileHandle.standardInput.readDataToEndOfFile()
 guard let value = try? JSONSerialization.jsonObject(with: bytes) as? [String: String], value == ["password":"synthetic-transport-secret"] else { exit(11) }
}
let report: [String: Any] = ["state":"unlocked","user":"fixture","accessibility":false,"canLock":false,"canUnlock":false,"detail":"fixture separate app","quickUnlockConfigured":false]
FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: report))
`);
  const build=spawnSync('/usr/bin/xcrun',['swiftc',source,'-o',exe],{encoding:'utf8',timeout:30000});expect(build.status,build.stderr).toBe(0);
  const signed=spawnSync('/usr/bin/codesign',['--sign','-','--identifier','test.macbutler.screen-transport',app],{encoding:'utf8'});expect(signed.status,signed.stderr).toBe(0);
  const native=new MacHostScreen(exe);
  expect((await native.inspect()).detail).toBe('fixture separate app');
  const result=await native.run('unlock','synthetic-transport-secret');expect(result.state).toBe('unlocked');expect(JSON.stringify(result)).not.toContain('synthetic-transport-secret');
 }finally{rmSync(dir,{recursive:true,force:true});}
},60000);
it.skipIf(process.platform!=='darwin')('releases a credential FIFO when LaunchServices refuses to launch the app',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'butler-screen-refused-fixture-'));
 try{
  const native=new MacHostScreen(join(dir,'Missing.app/Contents/MacOS/Missing'));
  await expect(native.run('unlock','synthetic-cancelled-transport')).rejects.toThrow('主机锁屏组件操作未完成');
 }finally{rmSync(dir,{recursive:true,force:true});}
},25000);
