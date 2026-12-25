import {mkdirSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {buildLoginPreparation} from './build-login-preparation.mjs';
// Compatibility: keep the previously approved helper payload/name stable. Even
// cosmetic native-string edits change an ad-hoc signature and invalidate the
// existing macOS Accessibility and Keychain grant. See docs/host-screen-control.md.
export function buildHostScreen(root,serverStage){
 if(process.platform!=='darwin')return;
 const bundle=join(serverStage,'native/ButlerScreenControl.app'),bin=join(bundle,'Contents/MacOS/ButlerScreenControl');mkdirSync(dirname(bin),{recursive:true});
 const run=(command,args)=>{const result=spawnSync(command,args,{stdio:'inherit'});if(result.error)throw result.error;if(result.status!==0)throw Error('Host screen helper build failed');};
 const temporary=mkdtempSync(join(tmpdir(),'butler-screen-build-'));
 try{
  for(const arch of ['arm64','x86_64'])run('/usr/bin/xcrun',['swiftc',join(root,'native/host-screen/main.swift'),join(root,'native/host-screen/SessionState.swift'),join(root,'native/host-screen/CredentialStore.swift'),'-O','-target',`${arch}-apple-macosx13.0`,'-o',join(temporary,arch)]);
  run('/usr/bin/lipo',['-create',join(temporary,'arm64'),join(temporary,'x86_64'),'-output',bin]);
 }finally{rmSync(temporary,{recursive:true,force:true});}
 writeFileSync(join(bundle,'Contents/Info.plist'),'<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.macbutler.screen-control</string><key>CFBundleName</key><string>管家主机控制</string><key>CFBundleExecutable</key><string>ButlerScreenControl</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/><key>LSMinimumSystemVersion</key><string>13.0</string></dict></plist>');
 // Ad-hoc signing provides a bundle identity; it is not Apple notarization.
 run('/usr/bin/codesign',['--force','--sign','-','--identifier','com.macbutler.screen-control',bundle]);
 buildLoginPreparation(root,serverStage);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))buildHostScreen(resolve(dirname(fileURLToPath(import.meta.url)),'..'),resolve(process.argv[2]??'dist/server'));
