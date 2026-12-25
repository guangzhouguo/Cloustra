import {createHash} from 'node:crypto';
import {chmodSync,copyFileSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {bodyRevision,prepareBrainBody} from './prepare-brain-body.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export const bodySourceHash=root=>hash(Buffer.concat(['scripts/prepare-brain-body.mjs','scripts/build-brain-body.mjs'].map(p=>readFileSync(join(root,p)))));
export function stageBrainBody(root,serverStage,build=process.env.CLOUSTRA_BRAIN_BODY_BUILD||join(root,'.local/native-brain-body')){
 const metadata=join(build,'body-build-info.json');if(!existsSync(metadata))return false;
 const info=JSON.parse(readFileSync(metadata,'utf8'));
 if(info.version!==1||info.sourceRevision!==bodyRevision||info.sourceHash!==bodySourceHash(root)||info.platform!==process.platform||info.arch!==process.arch)throw Error('Owner body source/platform does not match; rebuild before packaging.');
 const name='cloustra-codex-body'+(process.platform==='win32'?'.exe':''),source=join(build,name);
 if(hash(readFileSync(source))!==info.sha256)throw Error('Owner body executable checksum mismatch.');
 const helper='codex-code-mode-host'+(process.platform==='win32'?'.exe':'');
 if(hash(readFileSync(join(build,helper)))!==info.helperSha256)throw Error('Owner body helper checksum mismatch.');
 const target=join(serverStage,'server/brain-inference');mkdirSync(target,{recursive:true});copyFileSync(source,join(target,name));chmodSync(join(target,name),0o755);
 copyFileSync(join(build,helper),join(target,helper));chmodSync(join(target,helper),0o755);
 copyFileSync(metadata,join(target,'body-build-info.json'));
 for(const file of ['LICENSE','NOTICE'])copyFileSync(join(build,file),join(target,'body-upstream-'+file));
 return true;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const root=dirname(dirname(fileURLToPath(import.meta.url))),source=resolve(process.argv[2]??join(root,'.local/owner-brain-capability-20261109/codex-source')),build=resolve(process.argv[3]??join(root,'.local/native-brain-body'));
 const sourceHash=bodySourceHash(root);
 prepareBrainBody(root,source,build);
 const target=join(build,'target');
 execFileSync(process.env.CLOUSTRA_CARGO??'cargo',['build','--offline','--locked','--profile','dev-small','-p','codex-app-server','--bin','codex-app-server','-p','codex-code-mode-host','--bin','codex-code-mode-host'],{cwd:join(build,'codex-rs'),env:{...process.env,CARGO_TARGET_DIR:target},stdio:'inherit'});
 if(bodySourceHash(root)!==sourceHash)throw Error('Owner body source changed during compilation; rebuild before packaging.');
 const suffix=process.platform==='win32'?'.exe':'',artifact=join(build,'cloustra-codex-body'+suffix);
 copyFileSync(join(target,'dev-small','codex-app-server'+suffix),artifact);chmodSync(artifact,0o755);
 const helper='codex-code-mode-host'+suffix;copyFileSync(join(target,'dev-small',helper),join(build,helper));chmodSync(join(build,helper),0o755);
 writeFileSync(join(build,'body-build-info.json'),JSON.stringify({version:1,sourceRevision:bodyRevision,sourceHash,platform:process.platform,arch:process.arch,helperSha256:hash(readFileSync(join(build,helper))),sha256:hash(readFileSync(artifact))},null,2)+'\n',{mode:0o600});
 console.log('Owner body artifact verified for '+process.platform+'/'+process.arch);
}
