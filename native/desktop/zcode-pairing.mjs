import {createHash,randomUUID} from 'node:crypto';
import {lstat,readFile,rename,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {validPairingURL} from './host.mjs';

// Keep bearer URLs out of tab history, the renderer IPC response and logs.
// A pairing may be remembered only for the current signed-in desktop account.
export function zcodePairing({profile,origin,account,storage,platform=process.platform}){
 const scope=createHash('sha256').update(JSON.stringify(['zcode-v1',origin,account])).digest('hex');
 const file=join(profile,'zcode-'+scope+'.bin');
 function supported(){
  return !!(account&&origin&&storage?.isEncryptionAvailable()&&(platform!=='linux'||
   ['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(storage.getSelectedStorageBackend?.())));
 }
 return {
  supported,
  async load(){
   try{
    if(!supported())return;
    const st=await lstat(file);
    if(!st.isFile()||st.nlink!==1||st.size>65536||platform!=='win32'&&(st.mode&0o077)||process.getuid&&st.uid!==process.getuid())return;
    const value=JSON.parse(storage.decryptString(await readFile(file)));
    if(value.scope===scope&&validPairingURL(value.url))return value.url;
   }catch{/* Missing, damaged or locked pairings require a new user choice. */}
  },
  async remember(url){
   if(!supported()||!validPairingURL(url))throw Error('无法安全保存 ZCode 配对。');
   const data=storage.encryptString(JSON.stringify({scope,url})),temp=file+'.'+randomUUID()+'.tmp';
   try{await writeFile(temp,data,{mode:0o600,flag:'wx',flush:true});await rename(temp,file);}
   finally{await unlink(temp).catch(()=>{});}
  },
  async forget(){await unlink(file);}
 };
}
