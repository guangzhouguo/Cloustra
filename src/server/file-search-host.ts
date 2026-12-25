import {execFile} from 'node:child_process';
import {closeSync,constants,fstatSync,openSync,readSync} from 'node:fs';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {posix,win32} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {safeSearchPathSyntax,sameSearchPath,unsafeSearchFileName,withinSearchRoot} from './file-search-fs-safety.js';

const folderNames = {documents:'Documents',downloads:'Downloads',desktop:'Desktop'} as const;
type Folder = keyof typeof folderNames;
const folders = Object.keys(folderNames) as Folder[];
const xdgNames = {documents:'DOCUMENTS',downloads:'DOWNLOAD',desktop:'DESKTOP'};
const knownFolders = {
  documents:'{FDD39AD0-238F-46AF-ADB4-6C85480369C7}',
  downloads:'{374DE290-123F-4565-9164-39C4925E467B}',
  desktop:'{B4BFCC3A-DB2C-424C-B029-7FE99A87C641}',
};
export function supportedSearchHost(platform: NodeJS.Platform) {
  return platform === 'darwin' || platform === 'win32' || platform === 'linux';
}

function xdgUserDirs(configHome: string) {
  if (!posix.isAbsolute(configHome)) return '';
  let fd: number|undefined;
  try {
    fd = openSync(posix.join(configHome,'user-dirs.dirs'),constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 64*1024) return '';
    const data = Buffer.alloc(st.size);
    return data.subarray(0,readSync(fd,data,0,data.length,0)).toString('utf8');
  } catch {return '';} finally {if (fd !== undefined) closeSync(fd);}
}

// Treat user-dirs.dirs as data. Only literal absolute paths and the leading HOME
// variable from the XDG format are supported; no shell expansion is performed.
function linuxFolders(home: string, configHome: string) {
  const values = new Map<string,string>();
  for (const line of xdgUserDirs(configHome).split(/\r?\n/u)) {
    const match = /^\s*XDG_(DOCUMENTS|DOWNLOAD|DESKTOP)_DIR\s*=\s*"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/u.exec(line);
    if (!match) continue;
    const source = match[2];
    const suffix = source.replace(/^\$HOME(?=\/|$)|^\$\{HOME\}(?=\/|$)/u,'');
    const literal = suffix.replace(/\\(["\\$`])/gu,'$1');
    const unresolved = /(?<!\\)[$`]/u.test(suffix);
    values.set(match[1], unresolved ? '' : source === suffix ? literal : home + literal);
  }
  return values;
}

function loadWindowsShell() {
  const ffi: typeof import('koffi') = createRequire(import.meta.url)('koffi');
  const getSystem = ffi.load('kernel32.dll').func('uint32_t __stdcall GetSystemDirectoryW(void *, uint32_t)');
  const wide = Buffer.alloc(65536), length = getSystem(wide,wide.length/2);
  if (!length || length >= wide.length/2) throw new Error('无法定位 Windows 系统目录。');
  const system = wide.subarray(0,length*2).toString('utf16le');
  if (!safeSearchPathSyntax(system,'win32')) throw new Error('Windows 系统目录无效。');
  const ole = ffi.load(win32.join(system,'ole32.dll')), shell = ffi.load(win32.join(system,'shell32.dll'));
  const guid = ole.func('int32_t __stdcall CLSIDFromString(str16, void *)');
  const free = ole.func('void __stdcall CoTaskMemFree(void *)');
  const getFolder = shell.func('int32_t __stdcall SHGetKnownFolderPath(const void *, uint32_t, void *, _Out_ void **)');
  const init = ole.func('int32_t __stdcall CoInitializeEx(void *, uint32_t)');
  const uninit = ole.func('void __stdcall CoUninitialize()');
  const open = shell.func('intptr_t __stdcall ShellExecuteW(void *, str16, str16, str16, str16, int)');
  const parse = shell.func('int32_t __stdcall SHParseDisplayName(str16, void *, _Out_ void **, uint32_t, void *)');
  const reveal = shell.func('int32_t __stdcall SHOpenFolderAndSelectItems(void *, uint32_t, void *, uint32_t)');
  return {
    folder(key: Folder): string|undefined {
      const id = Buffer.alloc(16), ptr = [null];
      if (guid(knownFolders[key],id) < 0) return;
      try {
        // KF_FLAG_DONT_VERIFY avoids accessing mapped or redirected network folders.
        if (getFolder(id,0x4000,null,ptr) >= 0 && ptr[0]) return ffi.decode.string16(ptr[0]);
      } finally {if (ptr[0]) free(ptr[0]);}
    },
    act(action:'open'|'reveal',path:string) {
      // Keep COM initialization and the shell operation on the same thread.
      const hr = init(null,0x2 | 0x4);
      if (hr < 0 && hr !== -2147417850) throw new Error('Windows 资源管理器暂不可用。'); // RPC_E_CHANGED_MODE
      try {
        if (action === 'open') {
          if (Number(open(null,'open',path,null,null,1)) <= 32) throw new Error('没有可打开此文件的 Windows 应用。');
          return;
        }
        const pidl = [null];
        try {
          if (parse(path,null,pidl,0,null) < 0 || !pidl[0] || reveal(pidl[0],0,null,0) < 0)
            throw new Error('Windows 资源管理器未能定位文件。');
        } finally {if (pidl[0]) free(pidl[0]);}
      } finally {if (hr >= 0) uninit();}
    },
  };
}
let windowsShell: ReturnType<typeof loadWindowsShell>|undefined;
function shellApi() {return windowsShell ??= loadWindowsShell();}

interface FolderOptions {platform?:NodeJS.Platform; home?:string; configHome?:string; knownFolder?:(key:Folder) => string|undefined}
export function defaultSearchFolders(options: FolderOptions = {}) {
  const platform = options.platform ?? process.platform, home = options.home ?? homedir();
  const path = platform === 'win32' ? win32 : posix;
  const config = options.configHome ?? process.env.XDG_CONFIG_HOME;
  const xdg = platform === 'linux' ? linuxFolders(home,config && posix.isAbsolute(config) ? config : path.join(home,'.config')) : undefined;
  const result: {key:Folder;path:string}[] = [];
  if (!supportedSearchHost(platform)) return result;
  for (const key of folders) {
    let configured: string|undefined;
    if (platform === 'win32') {
      try {configured = options.knownFolder ? options.knownFolder(key) : shellApi().folder(key);}
      catch { /* Older hosts can still use their conventional profile subdirectories. */ }
    } else configured = xdg?.get(xdgNames[key]);
    const root = configured ?? path.join(home,folderNames[key]);
    if (!safeSearchPathSyntax(root,platform) || withinSearchRoot(root,home,platform) || sameSearchPath(root,path.parse(root).root,platform)) continue;
    if (!result.some(entry => sameSearchPath(entry.path,root,platform))) result.push({key,path:root});
  }
  return result;
}

// A person's account name or volume label is not evidence that each of its files
// belongs to that person. Candidate directories must be below those boundaries.
export function isContentSearchFolder(folder:string,platform:NodeJS.Platform=process.platform,home:string=homedir()) {
  const api = platform === 'win32' ? win32 : posix;
  if (!safeSearchPathSyntax(folder,platform) || withinSearchRoot(folder,home,platform)) return false;
  const parts = api.relative(api.parse(folder).root,folder).split(api.sep).filter(Boolean);
  return parts.length > 0 && !(parts.length <= 2 && /^(?:users|home|volumes)$/iu.test(parts[0]));
}

const exec = promisify(execFile);
type Command = (command:string, args:string[], signal:AbortSignal) => Promise<void>;
const launch: Command = async (command,args,signal) => {
  await exec(command,args,{signal,timeout:4500,maxBuffer:16*1024,windowsHide:true,shell:false});
};
interface ActionOptions {platform?:NodeJS.Platform; command?:Command; windows?:(action:'open'|'reveal',path:string) => void}
export async function dispatchSearchAction(action:'open'|'reveal',path:string,signal:AbortSignal, options:ActionOptions = {}) {
  signal.throwIfAborted();
  const platform = options.platform ?? process.platform;
  const api = platform === 'win32' ? win32 : posix;
  if (!supportedSearchHost(platform) || (action !== 'open' && action !== 'reveal') || !safeSearchPathSyntax(path,platform) ||
      ((action === 'open' || platform === 'win32') && unsafeSearchFileName(api.basename(path),platform)))
    throw Object.assign(new Error('无法对此文件执行该操作。'), {status:403});
  const command = options.command ?? launch;
  if (platform === 'win32') {
    if (options.windows) options.windows(action,path); else shellApi().act(action,path);
  } else if (platform === 'darwin') {
    await command('/usr/bin/open',action === 'reveal' ? ['-R',path] : [path],signal);
  } else {
    if (action === 'reveal') {
      const uri = pathToFileURL(path,{windows:false}).href.replaceAll("'","%27");
      try {
        await command('/usr/bin/gdbus',['call','--session','--dest','org.freedesktop.FileManager1','--object-path','/org/freedesktop/FileManager1',
          '--method','org.freedesktop.FileManager1.ShowItems', "['" + uri + "']", ''],signal);
        return;
      } catch {signal.throwIfAborted();}
    }
    await command('/usr/bin/xdg-open',[action === 'open' ? path : posix.dirname(path)],signal);
  }
}
