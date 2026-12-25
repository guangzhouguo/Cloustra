import {existsSync,lstatSync} from 'node:fs';
import {join} from 'node:path';

/** Integrity alone permits a valid package to omit an optional component.
 * An update must also retain capabilities already in use on this host. */
export function assertBrainCapabilitiesPreserved(previousServer,nextServer,dataDirectory){
 const suffix=process.platform==='win32'?'.exe':'';
 const names=['cloustra-native-inference','cloustra-codex-body','codex-code-mode-host'];
 for(const name of names){
  const relative=join('server/brain-inference',name+suffix);
  const required=existsSync(join(previousServer,relative))||name==='cloustra-native-inference'&&dataDirectory&&existsSync(join(dataDirectory,'brain-inference/native-qualification.json'));
  if(!required)continue;
  let stat;try{stat=lstatSync(join(nextServer,relative));}catch{}
  if(!stat?.isFile()||stat.isSymbolicLink()||!stat.size||process.platform!=='win32'&&!(stat.mode&0o111))throw Error('Update missing required brain component: '+name);
 }
}
