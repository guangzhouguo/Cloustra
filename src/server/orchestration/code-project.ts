import {gitExecutable,gitNull,codeGitEnvironment} from './git-runtime.js';
import {sameHostPath} from './host-path.js';
/** Opt-in host-enrolled Node/TypeScript projects. No shell or browser paths. */
import {spawnSync} from 'node:child_process';
import {existsSync,lstatSync,mkdirSync,readFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {codeFault,codeHash,type CodeContract} from './code-contract.js';

export const projectMaxBytes=1024*1024;
export const projectGitEnv=codeGitEnvironment;
export function projectGit(root:string,args:string[]):string {
 const r=spawnSync(gitExecutable(),['-c','core.hooksPath='+gitNull,'-c','core.fsmonitor=false',...args],{windowsHide:true,cwd:root,env:projectGitEnv,encoding:'utf8',timeout:60000,maxBuffer:4*1024*1024});
 if(r.status!==0)codeFault('CODE_GIT_FAILED');return r.stdout;
}
export function projectPath(path:string):boolean {
 return path.length<=200&&path.split('/').every(s=>/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(s)&&!s.endsWith('.')&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s)&&!['node_modules','dist','build','coverage'].includes(s)&&!/^credentials|^id_rsa|^id_ed25519/i.test(s))&&!/\.(pem|key|p12|pfx)$/i.test(path);
}
export function codeScopeAllows(c:CodeContract,scopes:string[],path:string):boolean {
 return c.project?projectPath(path)&&scopes.some(s=>s==='**'||(s.endsWith('/**')?path.startsWith(s.slice(0,-2)):s===path)):scopes.includes(path);
}
export function projectFiles(root:string):string[] {
 const paths=projectGit(root,['ls-files','--cached','--others','--exclude-standard','-z']).split('\0').filter(Boolean);
 if(paths.length>16384)codeFault('CODE_PROJECT_FILE_LIMIT');
 return [...new Set(paths.filter(projectPath))].sort();
}
export function projectDependencies(c:CodeContract):string {
 const path=join(c.sourceRepo,'node_modules');
 if(!existsSync(path)||!lstatSync(path).isDirectory()||lstatSync(path).isSymbolicLink()||!sameHostPath(realpathSync(path),path))codeFault('CODE_PROJECT_DEPENDENCIES_REQUIRED');
 return path;
}
export function projectHead(source:string):string {
 const head=projectGit(source,['rev-parse','HEAD']).trim();if(!/^[a-f0-9]{40}$/.test(head))codeFault('CODE_SOURCE_BASELINE_INVALID');return head;
}
/** Dependencies are shared read-only. Refuse a baseline requiring another install. */
export function assertProjectDependencies(c:CodeContract):void {
 projectDependencies(c);
 for(const file of ['package.json','package-lock.json']){
  const baseline=projectGit(c.sourceRepo,['show',`${c.baseline}:${file}`]);
  if(codeHash(readFileSync(join(c.sourceRepo,file)))!==codeHash(baseline))codeFault('CODE_PROJECT_DEPENDENCIES_CHANGED');
 }
}
export type ProjectCheck={check:'typecheck'|'unit';files?:string[]};
export function projectCheckArgs(c:CodeContract,selection:ProjectCheck):string[] {
 const deps=projectDependencies(c);
 if(selection.check==='typecheck'){
  if(selection.files?.length)codeFault('CODE_PROJECT_CHECK_INVALID');
  return [join(deps,'typescript/bin/tsc'),'--noEmit','--incremental','false','--project','tsconfig.json'];
 }
 if(selection.check!=='unit'||!selection.files?.length||selection.files.length>16||selection.files.some(f=>!projectPath(f)||!/^tests\/.+\.test\.[cm]?[jt]sx?$/.test(f)))codeFault('CODE_PROJECT_TEST_FILES_REQUIRED');
 return [join(deps,'vitest/vitest.mjs'),'run','--configLoader','runner','--project','unit','--pool','threads','--maxWorkers','2',...selection.files];
}
export function projectSandbox(root:string,c:CodeContract):{profile:string;temp:string} {
 const r=realpathSync(root),deps=projectDependencies(c),temp=join(r,'.butler-check');mkdirSync(temp,{mode:0o700,recursive:true});mkdirSync(join(r,'.local/test-vite-cache'),{mode:0o700,recursive:true});
 const q=(s:string)=>JSON.stringify(s);
 // Tests may execute project code, but cannot read personal data or change the
 // source checkout/dependency installation. Cache/temp output is task-owned.
 const profile=`(version 1)(allow default)(deny network*)(deny signal)(allow signal (target self))(deny file-write*)(deny file-read* (subpath "/Users") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/private/var/root") (subpath "/private/var/tmp") (subpath "/Volumes") (subpath "/Network"))(allow file-read-metadata)(allow file-read* (subpath ${q(r)}) (subpath ${q(deps)}) (literal ${q(realpathSync(process.execPath))}))(allow file-write* (subpath ${q(temp)}) (subpath ${q(join(r,'.local/test-vite-cache'))}))(deny file-read* (literal ${q(join(r,'.git'))}))(deny process-exec)(allow process-exec (literal ${q(realpathSync(process.execPath))}) (subpath ${q(deps)}))`;
 return {profile,temp};
}

export function assertProjectWritable(root:string,path:string):void {
 const tracked=spawnSync(gitExecutable(),['-c','core.hooksPath='+gitNull,'ls-files','--error-unmatch','--',path],{windowsHide:true,cwd:root,env:projectGitEnv,stdio:'ignore',timeout:15000});
 if(tracked.status===0)return;
 const ignored=spawnSync(gitExecutable(),['-c','core.hooksPath='+gitNull,'check-ignore','--',path],{windowsHide:true,cwd:root,env:projectGitEnv,stdio:'ignore',timeout:15000});
 if(ignored.status!==1)codeFault('CODE_PROJECT_IGNORED_PATH');
}
