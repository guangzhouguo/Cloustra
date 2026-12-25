import {createHash,randomUUID} from 'node:crypto';
import {lstatSync,readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';

const hash=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
const tokenOK=value=>typeof value==='string'&&/^[A-Za-z0-9+/]{128}$/.test(value);
const unavailable=()=>Error('请解锁本机系统凭据库后重试。');

// Only a website-scoped grant goes in this file. Never store the user's
// phrase, the personal vault key, a site URL or any website records here.
export function websiteDevice(profile,storage,accountOrigin,binding){
  const owner=hash(['website-device-v1',accountOrigin,binding.accountId,binding.brainId]);
  const file=join(profile,'website-device-'+owner+'.bin');
  function supported(){
    if(!storage?.isEncryptionAvailable()||process.platform==='linux'&&
       !['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(storage.getSelectedStorageBackend?.()))throw unavailable();
  }
  function scope(status){
    if(!status?.salt||!status.check?.iv||!status.check?.data)throw unavailable();
    return hash([owner,status.salt,status.check.iv,status.check.data]);
  }
  function present(){
    try{
      const st=lstatSync(file);
      if(!st.isFile()||st.nlink!==1||st.size>16384||process.platform!=='win32'&&(st.mode&0o077)||
        process.getuid&&st.uid!==process.getuid())throw unavailable();
      return true;
    }catch(error){if(error.code==='ENOENT')return false;throw error;}
  }
  return {
    present,
    load(status){
      if(!status?.check||!present())return;
      supported();
      try{
        const data=JSON.parse(storage.decryptString(readFileSync(file)));
        if(data?.scope===scope(status)&&tokenOK(data.token))return data.token;
      }catch{throw unavailable();}
    },
    save(status,token){
      supported();
      if(!tokenOK(token))throw unavailable();
      const bytes=storage.encryptString(JSON.stringify({scope:scope(status),token}));
      const temp=file+'.'+randomUUID();
      try{
        writeFileSync(temp,bytes,{mode:0o600,flag:'wx'});
        renameSync(temp,file);
      }catch{try{unlinkSync(temp);}catch{}throw unavailable();}
    },
    clear(){if(present())unlinkSync(file);}
  };
}
