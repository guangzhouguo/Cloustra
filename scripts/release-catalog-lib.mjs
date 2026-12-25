import {closeSync,cpSync,lstatSync,mkdirSync,openSync,readlinkSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join,parse,resolve,sep} from 'node:path';
import {z} from 'zod';
import {legacyBuildInfo,releaseSchema} from './release-lib.mjs';
import {inventoryDigest,readProductText,verifyProductRelease} from './product-release-lib.mjs';

const buildIdSchema=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/);
function present(path){try{return lstatSync(path);}catch(error){if(error.code==='ENOENT')return null;throw error;}}
function directory(path,create=false,systemAliasAncestor=false){
 const full=resolve(path),root=parse(full).root,parts=full.slice(root.length).split(sep).filter(Boolean);
 let current=root;
 for(const part of ['',...parts]){
  if(part)current=join(current,part);
  let stat=present(current);
  // Check parents first; never recursive-mkdir through an unchecked ancestor.
  if(!stat&&create){mkdirSync(current,{mode:0o700});stat=lstatSync(current);}
  if(!stat)throw Error('Catalog directory is missing');
  if(stat.isSymbolicLink()){
   // macOS ships these root-owned aliases. Validate their exact canonical
   // target, rather than accepting arbitrary realpath redirections.
   const systemAlias=process.platform==='darwin'&&stat.uid===0&&['/tmp','/var','/etc'].includes(current);
   const target=systemAlias?resolve(parse(current).root,readlinkSync(current)):null;
   if(!target||target!=='/private'+current)throw Error('Catalog ancestor symlink is not allowed');
   directory(target,false,current!==full);continue;
  }
  const trustedOwner=stat.uid===0||stat.uid===process.getuid?.();
  // Root-owned sticky temporary directories protect each owned child from
  // replacement by other users. Never allow a writable catalog/source leaf.
  const stickyAncestor=(current!==full||systemAliasAncestor)&&stat.uid===0&&(stat.mode&0o1000)!==0;
  if(!stat.isDirectory()||!trustedOwner||((stat.mode&0o022)!==0&&!stickyAncestor))throw Error('Catalog directories and ancestors must be trusted and not writable by others');
 }
}
function json(path){return JSON.parse(readProductText(path));}
function validateClient(source,envelope,trustedKeys,expected){
 directory(source);
 const product=verifyProductRelease(envelope,trustedKeys,expected);
 const digest=inventoryDigest(source);
 const inventory=JSON.parse(readProductText(join(source,'release-files.json'),{maxBytes:16*1024*1024}));
 if(Object.keys(inventory).some(name=>/\.map(?:\.|$)/i.test(name)))throw Error('Source maps are not published');
 const release=releaseSchema.parse(json(join(source,'release-info.json')));
 if(JSON.stringify(release)!==JSON.stringify(product.release)||digest!==product.clientInventorySha256||JSON.stringify(json(join(source,'build-info.json')))!==JSON.stringify(legacyBuildInfo(release)))throw Error('Catalog client does not match approved product release');
 readProductText(join(source,'index.html'),{maxBytes:1024*1024});
 return product;
}
/** Validate once when enrolling/selecting a release, not for each static asset. */
export function readCatalogRelease(root,buildId,trustedKeys,expected){
 buildIdSchema.parse(buildId);root=resolve(root);
 if(expected?.buildId!==undefined&&expected.buildId!==buildId)throw Error('Requested catalog build does not match expected release');
 const releases=join(root,'releases'),releaseRoot=join(releases,buildId),client=join(releaseRoot,'client');
 for(const path of [root,releases,releaseRoot])directory(path);
 const product=validateClient(client,json(join(releaseRoot,'product-release.json')),trustedKeys,{...expected,buildId});
 return {directory:client,product};
}
/** Maintainer-only filesystem publication; no uploaded scripts are executed. */
export function publishCatalogRelease(source,root,envelope,trustedKeys){
 source=resolve(source);root=resolve(root);
 const product=validateClient(source,envelope,trustedKeys),id=product.release.buildId;
 directory(root,true);const releases=join(root,'releases');directory(releases,true);
 const lock=join(root,'.publish.lock'),fd=openSync(lock,'wx',0o600);
 const destination=join(releases,id),staging=join(releases,'.staging-'+randomUUID());
 try{
  if(present(destination)){
   const prior=readCatalogRelease(root,id,trustedKeys);
   if(JSON.stringify(json(join(destination,'product-release.json')))!==JSON.stringify(envelope))throw Error('Cannot replace an immutable catalog release');
   return prior;
  }
  mkdirSync(staging,{mode:0o700});cpSync(source,join(staging,'client'),{recursive:true});
  validateClient(join(staging,'client'),envelope,trustedKeys);
  writeFileSync(join(staging,'product-release.json'),JSON.stringify(envelope)+'\n',{flag:'wx',mode:0o600,flush:true});
  renameSync(staging,destination);
  return {directory:join(destination,'client'),product};
 }finally{rmSync(staging,{recursive:true,force:true});closeSync(fd);rmSync(lock);}
}
