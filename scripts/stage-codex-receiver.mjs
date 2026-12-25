import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {chmodSync,copyFileSync,existsSync,lstatSync,mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {bodyRevision} from './prepare-brain-body.mjs';

// Official openai/codex release assets. Match the peeled tag used by the
// source build; never substitute the user's ordinary CLI or credentials.
const revision='4f093f2748667f3b0e6a07e3d4055121cbd3ce64';
const tag='rust-v0.166.0-alpha.6';
const digests={
 'codex-app-server-aarch64-apple-darwin.tar.gz':'c1af0424b5fcd3b88e8b4489cba29b6b2faaabe445e3eec922daaa522478e66e',
 'codex-app-server-aarch64-pc-windows-msvc.exe.tar.gz':'09c77a5d0ef120f60df274d0e06b3417b4f8d10fc24beb723b989cbaf2ebffae',
 'codex-app-server-aarch64-unknown-linux-musl.tar.gz':'ecb3bcbd506ccd5fd9d93f6204fb9d23df6a46caed8de83b41184879cafba98f',
 'codex-app-server-x86_64-apple-darwin.tar.gz':'02067fb27628f65c3168ddcdbc4b47f4358376f088afef9232600933de287cfc',
 'codex-app-server-x86_64-pc-windows-msvc.exe.tar.gz':'8ec2c1a9ebdb4241e2659b73ce310e0e501fbfe82b8bc96ae57877c31a7af6c0',
 'codex-app-server-x86_64-unknown-linux-musl.tar.gz':'9cc34682a6fd0829f0b7221ea2f9a0fe64251e48ddf621b2ae45c404bbe975fa',
 'codex-code-mode-host-aarch64-apple-darwin.tar.gz':'07e6a45bd89222d6d0c2ee8fdae83cb310b2aa1cd5aaff032066ddbcd45b7b40',
 'codex-code-mode-host-aarch64-pc-windows-msvc.exe.tar.gz':'6c7045f019adfd73e762c6d051364c36b485eef09cef90ab9c909ce3531a6ecd',
 'codex-code-mode-host-aarch64-unknown-linux-musl.tar.gz':'a0feaeb1ee7ebe57ee7f13dfa724d1b6e732935cc31c48002a2a056843ed1750',
 'codex-code-mode-host-x86_64-apple-darwin.tar.gz':'d1d00ce17e2101adafb2dfbb90d015aa598cbee211b16a8e00e4187bf090ef86',
 'codex-code-mode-host-x86_64-pc-windows-msvc.exe.tar.gz':'84cac6eeeef0ead5cf9364dcaedfabe4a73095b2269be8ba5755b438a6189302',
 'codex-code-mode-host-x86_64-unknown-linux-musl.tar.gz':'eede6638ffeb3326c0f4c8699874debe950d97f4310324880e5efbe2cacec064',
 LICENSE:'d17f227e4df5da1600391338865ce0f3055211760a36688f816941d58232d8dc',
 NOTICE:'9d71575ecfd9a843fc1677b0efb08053c6ba9fd686a0de1a6f5382fd3c220915',
};
const sha256=file=>createHash('sha256').update(readFileSync(file)).digest('hex');

export function receiverAssets(platform,arch){
 if(bodyRevision!==revision)throw Error('Update the pinned Codex receiver archives for the new source revision.');
 const os={linux:'unknown-linux-musl',darwin:'apple-darwin',win32:'pc-windows-msvc.exe'}[platform];
 const cpu={arm64:'aarch64',x64:'x86_64'}[arch];
 const suffix=platform==='win32'?'.exe':'';
 const archive=(binary,installed)=>{
  const member=binary+'-'+cpu+'-'+os,name=member+'.tar.gz';
  if(!digests[name])throw Error('Unsupported Codex receiver: '+platform+'/'+arch);
  return {name,member,installed:installed+suffix,sha256:digests[name],url:'https://github.com/openai/codex/releases/download/'+tag+'/'+name};
 };
 return [archive('codex-app-server','cloustra-codex-body'),archive('codex-code-mode-host','codex-code-mode-host'),
  ...['LICENSE','NOTICE'].map(name=>({name,installed:'body-upstream-'+name,sha256:digests[name],url:'https://raw.githubusercontent.com/openai/codex/'+revision+'/'+name}))];
}

function getAsset(cache,asset){
 const path=join(cache,asset.name);
 function verify(file){
  const st=lstatSync(file);
  if(!st.isFile()||st.size>150*1024*1024||sha256(file)!==asset.sha256)
   throw Error('Codex receiver checksum mismatch: '+asset.name);
 }
 if(existsSync(path)){verify(path);return path;}
 const tmp=path+'.'+randomUUID()+'.part';
 try{
  execFileSync(process.platform==='win32'?'curl.exe':'curl',['-q','--fail','--location','--proto','=https','--proto-redir','=https',
   '--retry','2','--connect-timeout','15','--max-time','300','--silent','--show-error','--output',tmp,asset.url],{windowsHide:true});
  verify(tmp);
  renameSync(tmp,path);
  return path;
 }finally{rmSync(tmp,{force:true});}
}

// The release builder calls this only for a fresh server staging directory.
export function stageCodexReceiver(root,stage,platform=process.platform,arch=process.arch){
 const assets=receiverAssets(platform,arch);
 const cache=join(root,'.local/codex-body-downloads'),target=join(stage,'server/brain-inference');
 mkdirSync(cache,{recursive:true,mode:0o700});
 mkdirSync(target,{recursive:true});
 const manifest={version:1,platform,arch,sourceRevision:revision,buildOrigin:'official-upstream-prebuilt',tag,artifacts:{}};
 for(const asset of assets){
  const path=getAsset(cache,asset),out=join(target,asset.installed);
  if(asset.member){
   execFileSync(process.platform==='win32'?'tar.exe':'tar',['-xzf',path,'-C',target,asset.member],{windowsHide:true});
   const binary=join(target,asset.member);
   if(!lstatSync(binary).isFile())throw Error('Invalid Codex receiver binary: '+asset.member);
   renameSync(binary,out);chmodSync(out,0o755);
  }else copyFileSync(path,out);
  manifest.artifacts[asset.installed]={source:asset.name,sourceSHA256:asset.sha256,sha256:sha256(out)};
 }
 writeFileSync(join(target,'body-build-info.json'),JSON.stringify(manifest,null,2)+'\n');
}
