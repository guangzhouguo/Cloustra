import {createHash} from 'node:crypto';
import {readFileSync,existsSync,mkdirSync,mkdtempSync,renameSync,rmSync,lstatSync,readdirSync,realpathSync,readlinkSync} from 'node:fs';
import {join,dirname,resolve,sep} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
export const sparkleVersion='2.10.0';
export const sparkleSha256='c2bf58aa8387266ac179357b1415d6f2635f044da8be41042af32425dae6da0c';
export function verifySparkleArchive(file){if(createHash('sha256').update(readFileSync(file)).digest('hex')!==sparkleSha256)throw Error('Sparkle archive checksum mismatch');}
export function verifySparkleFramework(framework){
 const root=realpathSync(framework);
 function walk(path){for(const name of readdirSync(path)){const file=join(path,name),stat=lstatSync(file);if(stat.isSymbolicLink()){const target=realpathSync(file);if(!target.startsWith(root+sep))throw Error('External framework symlink is forbidden');}else if(stat.isDirectory())walk(file);else if(!stat.isFile())throw Error('Invalid framework file');}}
 walk(framework);execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',framework],{stdio:'ignore'});
}
export function ensureSparkle(root){
 const cache=join(homedir(),'.cache/mac-butler-build/sparkle',sparkleVersion);mkdirSync(cache,{recursive:true});
 const archive=join(cache,'Sparkle.tar.xz'),framework=join(cache,'distribution/Sparkle.framework');
 if(!existsSync(archive)){
  const partial=archive+'.'+process.pid+'.partial';execFileSync('curl',['--fail','--location','--proto','=https','--connect-timeout','10','--max-time','120','--retry','2','--silent','--show-error','--output',partial,`https://github.com/sparkle-project/Sparkle/releases/download/${sparkleVersion}/Sparkle-${sparkleVersion}.tar.xz`],{stdio:'inherit'});verifySparkleArchive(partial);renameSync(partial,archive);
 }
 verifySparkleArchive(archive);
 if(!existsSync(framework)){
  const stage=mkdtempSync(join(cache,'extract-'));try{execFileSync('tar',['-xf',archive,'-C',stage]);verifySparkleFramework(join(stage,'Sparkle.framework'));renameSync(stage,join(cache,'distribution'));}finally{rmSync(stage,{recursive:true,force:true});}
 }
 verifySparkleFramework(framework);return framework;
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
 try{console.log(ensureSparkle(resolve(dirname(fileURLToPath(import.meta.url)),'..')));}catch(error){console.error(error.message);process.exitCode=1;}
}
