import {lstatSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {readRelease,verifyDirectory} from './release-lib.mjs';
import {inventoryDigest,productKeyId,readProductText,verifyProductRelease} from './product-release-lib.mjs';

// This runtime has no v2 enrollment capability yet. Future capabilities must be
// declared here only when their actual installed implementation is available.
const supportedCapabilities=[];
function present(path){try{lstatSync(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
export function packageProductOptions(args){
 const option=flag=>{const indexes=args.flatMap((value,index)=>value===flag?[index]:[]);if(!indexes.length)return null;
  const value=args[indexes[0]+1];if(indexes.length!==1||!value||value.startsWith('--'))throw Error(`Invalid ${flag} option`);return value;};
 const descriptor=option('--product-release'),key=option('--trust-key');
 if(!descriptor&&!key)return null;
 if(!descriptor||!key||!args.includes('--skip-build'))throw Error('Product binding requires --product-release, --trust-key and --skip-build after signing the build');
 return {descriptor,key};
}
function validate(root,envelope,publicKey){
 const client=readRelease(join(root,'dist/client')),server=readRelease(join(root,'dist/server'));
 if(JSON.stringify(client)!==JSON.stringify(server))throw Error('Product client and server builds do not match');
 const product=verifyProductRelease(envelope,{[productKeyId(publicKey)]:publicKey},{buildId:client.buildId,channel:client.channel,hostApiVersion:server.apiVersion,capabilities:supportedCapabilities});
 if(JSON.stringify(product.release)!==JSON.stringify(client))throw Error('Product release identity does not match installed build');
 if(inventoryDigest(join(root,'dist/client'))!==product.clientInventorySha256)throw Error('Product client inventory mismatch');
 const serverFiles=verifyDirectory(join(root,'dist/server'));
 if(Object.keys(serverFiles).some(name=>name.endsWith('.map')))throw Error('Source maps are not allowed in product packages');
 // inventoryDigest already verifies the client; inspect its bounded manifest
 // for files intentionally disallowed from distributed client releases.
 const clientFiles=JSON.parse(readProductText(join(root,'dist/client/release-files.json'),{maxBytes:16*1024*1024}));
 if(Object.keys(clientFiles).some(name=>name.endsWith('.map')))throw Error('Source maps are not allowed in product packages');
 return {envelope,publicKey,product};
}
export function readPackageProduct(root,options){
 const descriptor=options?.descriptor??join(root,'product-release.json'),key=options?.key??join(root,'product-trust.pem');
 const hasDescriptor=present(descriptor),hasKey=present(key);
 if(!options&&!hasDescriptor&&!hasKey)return null;
 if(!hasDescriptor||!hasKey)throw Error('Incomplete product release configuration');
 return validate(root,JSON.parse(readProductText(descriptor)),readProductText(key,{maxBytes:4096}));
}
export function writePackageProduct(root,config){
 if(!config)return;
 validate(root,config.envelope,config.publicKey);
 writeFileSync(join(root,'product-release.json'),JSON.stringify(config.envelope)+'\n',{flag:'wx',mode:0o644});
 writeFileSync(join(root,'product-trust.pem'),config.publicKey,{flag:'wx',mode:0o644});
}
