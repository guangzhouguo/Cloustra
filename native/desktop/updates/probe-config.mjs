import {constants,lstat,mkdir,open,realpath} from './raw-fs.mjs';
import {basename,dirname,join,resolve} from 'node:path';
const fail=()=>{throw Error('Runtime probe requires a canonical private fixture and bounded request');};
async function privateDirectory(path){const info=await lstat(path);if(!info.isDirectory()||info.isSymbolicLink()||info.uid!==process.getuid()||info.mode&0o077)fail();}
/** Built-in diagnostics accept only synthetic cipher operations in their own
 * private fixture; no caller-selected profile, keychain item or plaintext. */
export async function readRuntimeProbe(path){
 if(typeof path!=='string'||resolve(path)!==path||await realpath(path)!==path)fail();
 const directory=dirname(path);await privateDirectory(directory);
 const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);let value;
 try{const info=await handle.stat();if(!info.isFile()||info.nlink!==1||info.uid!==process.getuid()||info.mode&0o077||info.size>4096)fail();value=JSON.parse(await handle.readFile('utf8'));}finally{await handle.close();}
 if(Object.keys(value).sort().join(',')!=='format,operation,resultFile'||value.format!=='cloustra-runtime-probe-v1'||!['inspect','seed','check'].includes(value.operation)||!/^runtime-probe-result-[A-Za-z0-9_-]{1,64}\.json$/.test(value.resultFile)||value.resultFile===basename(path))fail();
 const runtimeRoot=join(directory,'host'),profile=join(directory,'profile');
 for(const folder of [runtimeRoot,profile]){await mkdir(folder,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error;});await privateDirectory(folder);}
 return Object.freeze({directory,runtimeRoot,profile,operation:value.operation,resultPath:join(directory,value.resultFile),cipherPath:join(directory,'runtime-probe-continuity.bin')});
}
