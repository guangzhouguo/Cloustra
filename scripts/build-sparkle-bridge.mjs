import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';

// Use only Node-API symbols supplied by the Electron main process. The add-on
// travels with the signed app, so its framework search path must move with it.
export function buildSparkleBridge({root,bundle,sparkle,arch}){
 if(process.platform!=='darwin'||!['arm64','x64'].includes(arch))throw Error('Unsupported macOS updater build target');
 const target=(arch==='x64'?'x86_64':arch)+'-apple-macosx13.0';
 const dir=mkdtempSync(join(tmpdir(),'cloustra-sparkle-'));
 try{
  const object=join(dir,'bridge.o'),output=join(bundle,'Contents/Resources/cloustra-sparkle.node');
  const headers=resolve(dirname(process.execPath),'../include/node');
  execFileSync('/usr/bin/xcrun',['clang','-target',target,'-O2','-Wall','-Wextra','-I',headers,
   '-c',join(root,'native/mac-updater/bridge.c'),'-o',object],{stdio:'inherit'});
  execFileSync('/usr/bin/xcrun',['swiftc','-target',target,'-O','-parse-as-library','-module-name','CloustraSparkle',
   join(root,'native/DesktopUpdater.swift'),join(root,'native/mac-updater/Bridge.swift'),object,
   '-framework','AppKit','-F',dirname(sparkle),'-framework','Sparkle',
   '-Xlinker','-bundle','-Xlinker','-undefined','-Xlinker','dynamic_lookup',
   '-Xlinker','-rpath','-Xlinker','@loader_path/../Frameworks','-o',output],{stdio:'inherit'});
  execFileSync('/usr/bin/codesign',['--force','--sign','-','--identifier','com.cloustra.sparkle-bridge',output]);
  execFileSync('/usr/bin/codesign',['--verify','--strict',output]);
  return output;
 }finally{rmSync(dir,{force:true,recursive:true});}
}
