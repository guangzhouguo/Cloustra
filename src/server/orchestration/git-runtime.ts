import {existsSync,statSync} from 'node:fs';
import {delimiter,isAbsolute,join} from 'node:path';

export const gitNull=process.platform==='win32'?'NUL':'/dev/null';
export function gitExecutable(){
 if(process.platform!=='win32')return '/usr/bin/git';
 const explicit=process.env.MAC_BUTLER_GIT_BINARY;
 const candidates=explicit?[explicit]:(process.env.PATH??'').split(delimiter).filter(isAbsolute).map(directory=>join(directory,'git.exe'));
 const executable=candidates.find(path=>isAbsolute(path)&&existsSync(path)&&statSync(path).isFile());
 if(!executable)throw Object.assign(Error('CODE_GIT_UNAVAILABLE'),{code:'CODE_GIT_UNAVAILABLE'});
 return executable;
}
export const codeGitEnvironment:NodeJS.ProcessEnv={PATH:process.env.PATH,HOME:process.platform==='win32'?'C:\\nonexistent':'/nonexistent',GIT_CONFIG_GLOBAL:gitNull,GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',...(process.platform==='win32'?{SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP}: {})};
