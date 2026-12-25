import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

export function buildMeetingOutline(root,stage){
 if(process.platform!=='darwin')return;
 const dir=mkdtempSync(join(tmpdir(),'cloustra-meeting-outline-'));
 const out=join(stage,'native','CloustraMeetingOutline');
 mkdirSync(join(stage,'native'),{recursive:true});
 try{
  const binaries=['arm64','x86_64'].map(arch=>{
   const bin=join(dir,arch);
   execFileSync('/usr/bin/xcrun',['swiftc',join(root,'native/meeting-outline/main.swift'),
    '-O','-target',arch+'-apple-macosx13.0','-o',bin],{stdio:'inherit'});
   return bin;
  });
  execFileSync('/usr/bin/lipo',['-create',...binaries,'-output',out]);
  execFileSync('/usr/bin/codesign',['--force','--sign','-','--identifier','com.cloustra.meeting-outline',out]);
  const addon=join(stage,'native','CloustraMeetingPicker.node');
  const headers=resolve(process.execPath,'../../include/node');
  execFileSync('/usr/bin/xcrun',['clang','-bundle','-O2','-fobjc-arc','-arch','arm64','-arch','x86_64',
   '-mmacosx-version-min=13.0','-framework','Foundation','-framework','ScreenCaptureKit','-undefined','dynamic_lookup',
   '-I',headers,join(root,'native/meeting-outline/picker.m'),'-o',addon],{stdio:'inherit'});
  execFileSync('/usr/bin/codesign',['--force','--sign','-','--identifier','com.cloustra.meeting-picker',addon]);
 }finally{rmSync(dir,{force:true,recursive:true});}
}
