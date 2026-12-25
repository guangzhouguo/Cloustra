import {readFileSync,accessSync,constants} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {createPublicKey} from 'node:crypto';
import {assertDevelopmentBuild,readRelease} from './release-lib.mjs';

export const developmentAppHelp=`云舱 Cloustra·开发版（工作台、浏览器和本机后台统一入口）
Usage: npm run app:development -- --update-public-key <public.pem> [--account-origin <https-origin>]
Linux local development installation: npm run app:development -- --local-install
--local-install leaves package updates unavailable until rebuilt with a trusted public key.
Requires a matching development build (npm run build), native/desktop dependencies, and Apple Silicon macOS or Linux x64/arm64.
Defaults: this checkout and the current Node executable. Optional --host-root / --host-node must be absolute.
--sign-identity <certificate SHA-1> overrides .local/desktop-signing.json (source checkout, then --host-root). Without either, signing is ad hoc.
Existing fixed-shell installations build signed content modules by default. --full-shell explicitly rebuilds the macOS bundle and may require system authorization.
--unified remains a compatibility alias. Standalone browser packaging is retired.
The resulting app is bound to this computer; teammates must build in their own checkout.`;

export function developmentAppConfig(args,{root,node=process.execPath,platform=process.platform,arch=process.arch}){
 const options=new Map();
 for(let i=0;i<args.length;i++){
  const flag=args[i];
  if(flag==='--unified')continue;
  if(flag==='--local-install'){if(options.has(flag))throw Error('Duplicate --local-install');options.set(flag,true);continue;}
  if(flag==='--full-shell'){if(options.has(flag))throw Error(`Duplicate option ${flag}`);options.set(flag,true);continue;}
  if(!['--host-root','--host-node','--update-public-key','--account-origin','--sign-identity','--runtime-signing-key'].includes(flag))throw Error(`Unknown option ${flag}. Only unified development packaging is supported.`);
  if(options.has(flag)||!args[i+1]||args[i+1].startsWith('--'))throw Error(`Expected one value for ${flag}`);
  options.set(flag,args[++i]);
 }
 if(!(platform==='darwin'&&arch==='arm64'||platform==='linux'&&['x64','arm64'].includes(arch)))throw Error('统一桌面支持 Apple Silicon macOS 和 Linux x64/arm64；不支持此平台或架构。');
 const host={root:options.get('--host-root')??root,node:options.get('--host-node')??node};
 if(!isAbsolute(host.root)||!isAbsolute(host.node))throw Error('Host root and Node executable must be absolute paths');
 const accountOrigin=options.get('--account-origin');
 if(accountOrigin){const parsed=new URL(accountOrigin);if(parsed.protocol!=='https:'||parsed.origin!==accountOrigin||parsed.username||parsed.password)throw Error('Account service must be a canonical HTTPS origin');}
 const publicKeyPath=options.get('--update-public-key');
 const localInstall=options.has('--local-install');
 if(localInstall&&(platform!=='linux'||publicKeyPath))throw Error('--local-install only supports Linux without --update-public-key');
 if(!publicKeyPath&&!localInstall)throw Error('需要 --update-public-key <public.pem>；Linux 本机开发安装可显式使用 --local-install，暂不启用安装包更新。');
 let publicKey=null;
 if(publicKeyPath){
 const pem=readFileSync(publicKeyPath,'utf8');
 // createPublicKey also accepts private keys; never copy such input into an app.
 if(!/^-----BEGIN PUBLIC KEY-----\s+[A-Za-z0-9+/=\s]+-----END PUBLIC KEY-----\s*$/.test(pem))throw Error('Expected a public PEM key, never a private key');
 const key=createPublicKey(pem);
 if(key.asymmetricKeyType!=='ed25519')throw Error('Update public key must be Ed25519');
 publicKey=key.export({type:'spki',format:'pem'});
 }
 accessSync(host.node,constants.X_OK);
 const release=assertDevelopmentBuild(root);
 if(host.root!==root){
  // A fixed-shell update consumes the installed build as its delta base. The
  // full-shell path binds to a preinstalled backend and must already match it.
  const hostRelease=readRelease(join(host.root,'dist/server'));
  if(hostRelease.channel!=='development')throw Error('不能覆盖其他通道的安装。');
 }
 let signIdentity=options.get('--sign-identity');
 if(!signIdentity)for(const directory of new Set([root,host.root])){
  try{signIdentity=JSON.parse(readFileSync(join(directory,'.local/desktop-signing.json'),'utf8')).identity;if(typeof signIdentity!=='string')throw Error('Invalid signing identity');break;}
  catch(error){if(error.code!=='ENOENT')throw error;}
 }
 if(signIdentity&&!/^[a-fA-F0-9]{40}$/.test(signIdentity))throw Error('Invalid signing identity: expected certificate SHA-1');
 const runtimeSigningKey=options.get('--runtime-signing-key')??join(host.root,'.local/cloustra-update-signing/private.pem');
 if(!isAbsolute(runtimeSigningKey))throw Error('Runtime signing key path must be absolute');
 return {host,release,accountOrigin,signIdentity:signIdentity??'-',publicKey,...(localInstall?{localInstall:true}:{}),fullShell:options.get('--full-shell')===true,runtimeSigningKey};
}
