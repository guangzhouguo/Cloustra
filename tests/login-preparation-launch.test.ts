import {it,expect} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {MacLoginPreparation} from '../src/server/host-screen/preparation';

// This fixture never reads screen state, requests permissions, or posts input.
// It checks the real LaunchServices transport with an intentionally invalid
// prepare report, so a successful app launch cannot be mistaken for readiness.
it.skipIf(process.platform!=='darwin')('launches preparation with its own app identity, no stdin, and validates the report',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'butler-preparation-fixture-'));
 const app=join(dir,'Fixture.app'),exe=join(app,'Contents/MacOS/Fixture');
 try{
  mkdirSync(join(app,'Contents/MacOS'),{recursive:true});
  writeFileSync(join(app,'Contents/Info.plist'),'<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>test.macbutler.login-transport</string><key>CFBundleExecutable</key><string>Fixture</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>');
  const source=join(dir,'main.swift');
  writeFileSync(source,`import AppKit
let app = NSApplication.shared; app.setActivationPolicy(.prohibited)
guard CommandLine.arguments.count == 2, getppid() == 1, FileHandle.standardInput.readDataToEndOfFile().isEmpty else { exit(10) }
let report: [String: Any] = CommandLine.arguments[1] == "prepare"
  ? ["accessibility":true,"phase":"ready","unexpected":"rejected"]
  : ["accessibility":true,"phase":"available"]
FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: report))
`);
  const build=spawnSync('/usr/bin/xcrun',['swiftc',source,'-o',exe],{encoding:'utf8',timeout:30000});expect(build.status,build.stderr).toBe(0);
  const signed=spawnSync('/usr/bin/codesign',['--sign','-','--identifier','test.macbutler.login-transport',app],{encoding:'utf8'});expect(signed.status,signed.stderr).toBe(0);
  const helper=new MacLoginPreparation(exe);
  expect(await helper.inspect()).toBe('ready');
  await expect(helper.prepare()).rejects.toThrow('登录界面准备组件不可用');
  await expect(helper.permissions()).resolves.toBeUndefined();
 }finally{rmSync(dir,{recursive:true,force:true});}
},60000);
