import {spawnSync} from 'node:child_process';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=dirname(dirname(fileURLToPath(import.meta.url)));

// Phones ship the complete workspace. Codex runs on its selected host.
// Never substitute the sync utility or copy a desktop executable into an APK/IPA.
export function phoneBuild(platform,env=process.env){
 if(platform==='android'){
  const url=new URL(env.WORKSPACE_URL||'https://124.222.223.85:8445/');
  if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)
   throw Error('Expected a development workspace HTTPS origin.');
  const cwd=join(root,'native/android');
  const java=process.platform==='win32'?'java.exe':'java';
  return {cwd,command:env.JAVA_HOME?join(env.JAVA_HOME,'bin',java):java,
   args:['-classpath',join(cwd,'gradle/wrapper/gradle-wrapper.jar'),'org.gradle.wrapper.GradleWrapperMain',
    '-PworkspaceUrl='+url.origin,':workspace:assembleDevelopment']};
 }
 if(platform==='ios')return {cwd:root,command:'xcodebuild',args:[
  '-project','native/mobile/ButlerMobile.xcodeproj','-scheme','ButlerMobile','-configuration','Debug',
  '-sdk','iphoneos','-derivedDataPath','native/mobile/DerivedData','build','CODE_SIGNING_ALLOWED=NO']};
 throw Error('Usage: build-phone.mjs android|ios');
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const {cwd,command,args}=phoneBuild(process.argv[2]);
 const result=spawnSync(command,args,{cwd,stdio:'inherit'});
 if(result.error)throw result.error;
 process.exitCode=result.status??1;
}
