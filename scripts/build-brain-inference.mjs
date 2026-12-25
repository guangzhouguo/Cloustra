import {createHash} from 'node:crypto';
import {copyFileSync,chmodSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';import {fileURLToPath} from 'node:url';import {execFileSync} from 'node:child_process';
const revision='4f093f2748667f3b0e6a07e3d4055121cbd3ce64';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export function brainSourceHash(root){return hash(Buffer.concat(['src/main.rs','src/lib.rs','Cargo.lock'].map(name=>readFileSync(join(root,'native/brain-inference',name)))));}
/** Copy only a locally built, verified native artifact. No implicit downloads,
 * credentials, compiler installation or proxy changes during app packaging. */
export function stageBrainInference(root,serverStage,build=process.env.CLOUSTRA_BRAIN_NATIVE_BUILD||join(root,'.local/native-brain-build')){
 const metadata=join(build,'build-info.json');if(!existsSync(metadata))return false;
 const info=JSON.parse(readFileSync(metadata,'utf8'));
 if(info.version!==1||info.sourceRevision!==revision||info.sourceHash!==brainSourceHash(root)||info.platform!==process.platform||info.arch!==process.arch)throw Error('Native inference build does not match this source/platform; rebuild it before packaging.');
 const name='cloustra-native-inference'+(process.platform==='win32'?'.exe':''),source=join(build,'target/debug',name);
 if(hash(readFileSync(source))!==info.sha256)throw Error('Native inference executable checksum mismatch.');
 const target=join(serverStage,'server/brain-inference');mkdirSync(target,{recursive:true});copyFileSync(source,join(target,name));chmodSync(join(target,name),0o755);
 for(const file of ['LICENSE','NOTICE','build-info.json'])copyFileSync(join(build,file),join(target,file==='build-info.json'?'native-build-info.json':'upstream-'+file));
 return true;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const root=dirname(dirname(fileURLToPath(import.meta.url))),source=resolve(process.argv[2]??join(root,'.local/owner-brain-capability-20261109/codex-source')),build=resolve(process.argv[3]??join(root,'.local/native-brain-build'));
 execFileSync(process.execPath,[join(root,'scripts/prepare-brain-native.mjs'),source,build],{cwd:root,stdio:'inherit'});
 execFileSync(process.env.CLOUSTRA_CARGO??'cargo',['build','--offline','--locked','--manifest-path',join(build,'Cargo.toml')],{cwd:root,stdio:'inherit'});
 const name='cloustra-native-inference'+(process.platform==='win32'?'.exe':'');
 for(const file of ['LICENSE','NOTICE'])copyFileSync(join(source,file),join(build,file));
 writeFileSync(join(build,'build-info.json'),JSON.stringify({version:1,sourceRevision:revision,sourceHash:brainSourceHash(root),platform:process.platform,arch:process.arch,sha256:hash(readFileSync(join(build,'target/debug',name)))},null,2)+'\n',{mode:0o600});
 console.log('Native inference artifact verified for '+process.platform+'/'+process.arch);
}
