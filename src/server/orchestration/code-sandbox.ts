import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import {windowsCodeSandbox} from './windows-code-sandbox.js';
/** Native Node remains able to read system runtime files. Personal, temporary,
 * external-volume files are denied; task data is an exact literal allowlist.
 * No writable filesystem, network, child process, or signals to other PIDs. */
export function codeTestSandboxProfile(root:string,files:string[],executable=process.execPath):string {
 const literals=`(literal ${JSON.stringify(realpathSync(root))}) `+files.map(f=>`(literal ${JSON.stringify(join(realpathSync(root),f))})`).join(' ');
 return `(version 1)(allow default)(deny network*)(deny signal)(allow signal (target self))(deny file-write*)(deny file-read* (subpath "/Users") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/private/var/root") (subpath "/private/var/tmp") (subpath "/Volumes") (subpath "/Network") (subpath "/opt"))(allow file-read-metadata)(allow file-read* ${literals})(deny process-fork)(deny process-exec)(allow process-exec (literal ${JSON.stringify(realpathSync(executable))}))`;
}

/** Mount only declared task files and runtime libraries. The source checkout,
 * personal home, Git metadata and host network are absent from this namespace.
 * Exact-file checks additionally use Node's permission model to prohibit child
 * processes, addons and workers; project checks retain their enrolled deps. */
export function codeTestSandboxCommand(root:string,files:string[],args:string[],profile:string,project?:{dependencies:string;temp:string}) {
 if(process.platform==='win32')return windowsCodeSandbox(root,files,args,project);
 if(process.platform==='darwin')return {command:'/usr/bin/sandbox-exec',args:['-p',profile,process.execPath,...args]};
 if(process.platform!=='linux')throw Error('CODE_TEST_SANDBOX_UNSUPPORTED');
 const executable=realpathSync(process.execPath),directory=realpathSync(root);
 const mount=['--unshare-all','--die-with-parent','--new-session','--cap-drop','ALL','--proc','/proc','--dev','/dev','--tmpfs','/tmp'];
 for(const path of ['/usr/lib','/usr/lib64','/etc/ld.so.cache'])if(existsSync(path))mount.push('--ro-bind',path,path);
 mount.push('--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64','--ro-bind',executable,executable,'--dir',directory);
 for(const file of files){const path=join(directory,file);if(existsSync(path))mount.push('--ro-bind',path,path);}
 if(project){
  const deps=realpathSync(project.dependencies),cache=join(directory,'.local/test-vite-cache');
  mount.push('--ro-bind',deps,deps,'--ro-bind',deps,join(directory,'node_modules'),'--bind',project.temp,project.temp,'--bind',cache,cache);
 }
 return {command:'/usr/bin/bwrap',args:[...mount,'--remount-ro','/tmp','--remount-ro','/dev','--remount-ro','/','--chdir',directory,'--',executable,...(project?[]:['--permission','--allow-fs-read=*']),...args]};
}
