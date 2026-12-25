import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';

export function buildLoginPreparation(root,serverStage){
 if(process.platform!=='darwin')return;
 const bundle=join(serverStage,'native/ButlerLoginPreparation.app'),bin=join(bundle,'Contents/MacOS/ButlerLoginPreparation');mkdirSync(dirname(bin),{recursive:true});
 const temporary=mkdtempSync(join(tmpdir(),'butler-login-build-'));
 const run=(command,args)=>{const result=spawnSync(command,args,{stdio:'inherit'});if(result.error)throw result.error;if(result.status!==0)throw Error('Login preparation helper build failed');};
 try{
  for(const arch of ['arm64','x86_64'])run('/usr/bin/xcrun',['swiftc',...['main','Events','Policy'].map(name=>join(root,'native/login-preparation',name+'.swift')),join(root,'native/host-screen/SessionState.swift'),'-O','-target',`${arch}-apple-macosx13.0`,'-o',join(temporary,arch)]);
  run('/usr/bin/lipo',['-create',join(temporary,'arm64'),join(temporary,'x86_64'),'-output',bin]);
 }finally{rmSync(temporary,{recursive:true,force:true});}
 writeFileSync(join(bundle,'Contents/Info.plist'),'<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.macbutler.login-preparation</string><key>CFBundleName</key><string>云舱登录界面准备</string><key>CFBundleExecutable</key><string>ButlerLoginPreparation</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/><key>LSMinimumSystemVersion</key><string>13.0</string></dict></plist>');
 run('/usr/bin/codesign',['--force','--sign','-','--identifier','com.macbutler.login-preparation',bundle]);
}
