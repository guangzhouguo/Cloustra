import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {createHash,generateKeyPairSync,sign,createPublicKey} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';
import {windowsCodexFiles,exists,inventory,privatePath,secureDirectory,validateWindowsPayload} from '../native/desktop/windows-update/files.mjs';

export async function windowsUpdateKey(root,channel='development'){
 const stable=channel==='stable';
 const location=stable?process.env.CLOUSTRA_WINDOWS_STABLE_SIGNING_DIR:process.env.CLOUSTRA_WINDOWS_SIGNING_DIR;
 if(stable&&!location)throw Error('Set CLOUSTRA_WINDOWS_STABLE_SIGNING_DIR to the stable release signing directory.');
 const directory=resolve(location??join(root,'.local/windows-update-signing'));secureDirectory(directory);
 const path=join(directory,'private.pem');
 if(!await exists(path)){
  if(stable)throw Error('The Windows stable signing key has not been provisioned.');
  const keys=generateKeyPairSync('ed25519');
  await writeFile(path,keys.privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx',mode:0o600});
 }
 if(!privatePath(path))throw Error('Windows 更新签名私钥权限不安全。');
 const privateKey=await readFile(path);
 const publicKey=createPublicKey(privateKey).export({type:'spki',format:'pem'});
 await writeFile(join(directory,'public.pem'),publicKey);
 return {privateKey,publicKey};
}
// The Windows runner may build a fresh installer with only the release public
// key. Its private inventory is a signing input, never an installable manifest.
export async function externalWindowsPublicKey(env=process.env){
 const path=env.CLOUSTRA_WINDOWS_STABLE_PUBLIC_KEY;
 if(!path||!isAbsolute(path)||env.CLOUSTRA_WINDOWS_STABLE_SIGNING_DIR)throw Error('Expected only the absolute Windows stable public key path.');
 const pem=await readFile(path,'utf8');
 if(!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?$/.test(pem)||pem.length>512)throw Error('Expected a single Ed25519 public key.');
 const key=createPublicKey(pem);
 if(key.asymmetricKeyType!=='ed25519')throw Error('Expected an Ed25519 public key.');
 return Buffer.from(key.export({type:'spki',format:'pem'}));
}

export async function prepareWindowsSigningRequest(directory,release,version){
 if(release.channel!=='stable'||release.tag!=='v'+version||release.version!==version)throw Error('External signing requires a tagged stable release.');
 if(await exists(join(directory,'..','Cloustra-Windows-update.json')))throw Error('Do not mix external and local Windows signing outputs.');
 const publicKey=await externalWindowsPublicKey();
 await writeFile(join(directory,'resources/cloustra-windows-update-public.pem'),publicKey,{flag:'wx'});
 const payload=JSON.stringify({format:1,platform:'win32',arch:'x64',channel:'stable',version,buildId:release.buildId,revision:release.revision,files:await inventory(directory)});
 validateWindowsPayload(payload,'stable');
 const path=join(directory,'..','Cloustra-Windows-payload.json');
 await writeFile(path,payload,{flag:'wx'});
 return path;
}

export async function signWindowsPackage(root,directory,release,version){
 const {privateKey,publicKey}=await windowsUpdateKey(root,release.channel);
 await writeFile(join(directory,'resources/cloustra-windows-update-public.pem'),publicKey);
 const payload=JSON.stringify({format:1,platform:'win32',arch:'x64',channel:release.channel,version,buildId:release.buildId,revision:release.revision,files:await inventory(directory)});
 const manifest={format:1,payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')};
 const path=join(directory,'..','Cloustra-Windows-update.json');
 await writeFile(path,JSON.stringify(manifest));
 return path;
}

export function writeWindowsArchives(directory,out,tar='tar.exe'){
 function zip(name,omit=[]){
  const path=join(out,name);
  execFileSync(tar,['-a','-cf',path,...omit.map(file=>'--exclude=./'+file),'-C',directory,'.'],{stdio:'inherit',windowsHide:true});
  writeFileSync(path+'.sha256',createHash('sha256').update(readFileSync(path)).digest('hex')+'  '+name+'\n');
  return path;
 }
 const archive=zip('Cloustra-Windows-x64.zip');
 const updateArchive=existsSync(join(directory,windowsCodexFiles[0]))
  ?zip('Cloustra-Windows-x64-core-update.zip',windowsCodexFiles):archive;
 return {archive,updateArchive};
}
