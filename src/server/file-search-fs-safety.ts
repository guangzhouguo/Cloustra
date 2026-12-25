import {posix,win32} from 'node:path';

export interface SearchFsFlags {hidden:boolean;alias:boolean;bundle:boolean;dataless:boolean}
const clear:Readonly<SearchFsFlags> = Object.freeze({hidden:false,alias:false,bundle:false,dataless:false});
const unreadable=()=>Object.assign(new Error('Unable to verify local filesystem attributes'),{code:'EIO'});
const forbidden=()=>Object.assign(new Error('Search requires an ordinary local path'),{code:'EACCES'});
const device=/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])$/iu;
const windowsLaunch=/\.(?:exe|com|scr|pif|cpl|ms[ipt]|msix(?:bundle)?|appx(?:bundle)?|dll|sys|drv|ocx|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|reg|scf|lnk|url|website|library-ms|search-ms|searchconnector-ms|settingcontent-ms|appref-ms|application|gadget|msc|sct|chm|xll|wll)$/iu;
const macLaunch=/\.(?:app|command|scpt|scptd|workflow|action|webloc|inetloc|fileloc|terminal|pkg|mpkg)$/iu;
const linuxLaunch=/\.(?:desktop|appimage)$/iu;
function invalidWindowsPart(part:string) {
  return /[<>:"|?*\x00-\x1f]|[. ]$/u.test(part) || device.test(part.split('.')[0].replace(/ +$/u,''));
}
export function safeSearchPathSyntax(path:string,platform:NodeJS.Platform=process.platform) {
  if (!path || path.includes('\0')) return false;
  if (platform!=='win32') return posix.isAbsolute(path) && !path.split('/').includes('..');
  // A local drive path cannot designate a UNC share, device, stream, or a DOS device alias.
  if (!/^[A-Za-z]:[\\/]/u.test(path)) return false;
  return path.slice(3).split(/[\\/]/u).every(part=>!part || (part!=='.' && part!=='..' && !invalidWindowsPart(part)));
}
export function unsafeSearchFileName(name:string,platform:NodeJS.Platform=process.platform) {
  if (platform==='win32') return /[\\/]/u.test(name) || invalidWindowsPart(name) || windowsLaunch.test(name);
  if (platform==='darwin') return macLaunch.test(name);
  return platform==='linux' && linuxLaunch.test(name);
}
function pathKey(path:string,platform:NodeJS.Platform) {
  if (platform==='win32') {
    // NTFS can enable case sensitivity per directory. Use the spelling from realpath
    // for components, folding only the drive letter and normalizing separators.
    const normalized=win32.normalize(path);
    return normalized.slice(0,1).toUpperCase()+normalized.slice(1).replace(/\\+$/u,'');
  }
  const normalized=posix.normalize(path).replace(/\/+$/u,'')||'/';
  return platform==='darwin'?normalized.normalize('NFC'):normalized;
}
export function sameSearchPath(a:string,b:string,platform:NodeJS.Platform=process.platform) {
  return safeSearchPathSyntax(a,platform) && safeSearchPathSyntax(b,platform) && pathKey(a,platform)===pathKey(b,platform);
}
export function withinSearchRoot(root:string,path:string,platform:NodeJS.Platform=process.platform) {
  if (!safeSearchPathSyntax(root,platform) || !safeSearchPathSyntax(path,platform)) return false;
  const base=pathKey(root,platform),candidate=pathKey(path,platform),separator=platform==='win32'?'\\':'/';
  return base===candidate || candidate.startsWith(base.endsWith(separator)?base:base+separator);
}

// The bits come from WINNT.H. Only active indirection/offline flags block a cloud
// item; ordinary pinned, sparse or compressed files can be fully local.
export function windowsSearchFlags(value:number):SearchFsFlags {
  if (!Number.isInteger(value) || value<0 || value>=0xffffffff) throw unreadable();
  return {hidden:!!(value & (0x2|0x4)),alias:!!(value & 0x400),bundle:false,
    dataless:!!(value & (0x1000|0x40000|0x400000))};
}
async function loadReader(platform:NodeJS.Platform) {
  // Only load the packaged native adapter on platforms with additional attributes.
  // Node lstat does not expose FinderInfo, BSD flags, or WIN32_FILE_ATTRIBUTE_DATA.
  const {load}=await import('koffi');
  if (platform==='darwin') {
    const lib=load('/usr/lib/libSystem.B.dylib');
    const get=lib.func('int getattrlist(const char *path, void *attrs, void *buf, size_t size, unsigned long options)');
    // struct attrlist, requesting ATTR_CMN_FNDRINFO and ATTR_CMN_FLAGS.
    const request=Buffer.alloc(24);request.writeUInt16LE(5);request.writeUInt32LE(0x44000,4);
    return async(path:string,signal:AbortSignal):Promise<SearchFsFlags>=>{
      const out=Buffer.alloc(40);
      const rc=await new Promise<number>((ok,no)=>get.async(path,request,out,out.length,1,(err:Error|null,n:number)=>err?no(err):ok(n)));
      signal.throwIfAborted();
      if (rc!==0 || out.readUInt32LE(0)!==out.length) throw unreadable();
      const finder=out.readUInt16BE(12),bsd=out.readUInt32LE(36);
      return {hidden:!!(finder&0x4000 || bsd&0x8000),alias:!!(finder&0x8000),bundle:!!(finder&0x2000),dataless:!!(bsd&0x40000000)};
    };
  }
  const lib=load('kernel32.dll');
  const get=lib.func('__stdcall','GetFileAttributesW','uint32',['str16']);
  const find=lib.func('__stdcall','FindFirstFileW','intptr_t',['str16','void *']);
  const close=lib.func('__stdcall','FindClose','int',['intptr_t']);
  const driveType=lib.func('__stdcall','GetDriveTypeW','uint32',['str16']);
  // Share only in-flight reads. A second query must revalidate a replaced junction
  // or a drive letter that was remapped after a file was discovered.
  const pending=new Map<string,Promise<number>>();
  function read(path:string,drive=false) {
    const key=(drive?'drive:':'file:')+path;
    const shared=pending.get(key);
    if(shared) return shared;
    const task=new Promise<number>((ok,no)=>{
      if (drive || path.length===3) {
        (drive?driveType:get).async(path,(err:Error|null,n:number)=>err?no(err):ok(n));
        return;
      }
      // WIN32_FIND_DATAW includes recall-on-open, a directory-enumeration-only
      // attribute. Using the exact leaf never enumerates the children of a placeholder.
      const data=Buffer.alloc(640);
      find.async(win32.toNamespacedPath(path),data,(err:Error|null,handle:number|bigint)=>{
        if (err) {no(err);return;}
        if (handle===-1 || handle===-1n) {no(unreadable());return;}
        try {if(!close(handle)) throw unreadable();ok(data.readUInt32LE(0));}
        catch(error){no(error);}
      });
    });
    pending.set(key,task);
    void task.finally(()=>pending.delete(key)).catch(()=>{});
    return task;
  }
  return (path:string,signal:AbortSignal,visibleFrom?:string)=>windowsSearchPathFlags(path,signal,read,visibleFrom);
}

export async function windowsSearchPathFlags(path:string,signal:AbortSignal,
  read:(path:string,drive?:boolean)=>Promise<number>,visibleFrom?:string):Promise<SearchFsFlags> {
  signal.throwIfAborted();
  if(!safeSearchPathSyntax(path,'win32')) throw forbidden();
  const root=path[0].toUpperCase()+':\\';
  const type=await read(root,true);
  if (![2,3,5,6].includes(type)) throw forbidden(); // removable, fixed, optical, RAM disk
  // The attributes describe the reparse point itself. Walk prefixes in order so
  // an exact-name lookup never needs to follow a known junction to probe a child.
  let current=root;
  const parts=['',...path.slice(3).split(/[\\/]/u).filter(Boolean)];
  for(const [i,part] of parts.entries()) {
    signal.throwIfAborted();
    if (part) current=win32.join(current,part);
    const flags=windowsSearchFlags(await read(current));
    // Visibility applies to the approved root and its descendants, checked by
    // the caller. An ancestor outside that scope (such as AppData) may be hidden.
    if (flags.alias || flags.dataless || (flags.hidden && (i===parts.length-1 ||
        (visibleFrom && withinSearchRoot(visibleFrom,current,'win32'))))) return flags;
  }
  signal.throwIfAborted();
  return clear;
}

let reader:ReturnType<typeof loadReader>|undefined;
export async function fileSearchFsFlags(path:string,signal:AbortSignal,visibleFrom?:string):Promise<SearchFsFlags> {
  signal.throwIfAborted();
  if (!safeSearchPathSyntax(path)) throw forbidden();
  if (process.platform==='linux') return clear;
  if (process.platform!=='darwin' && process.platform!=='win32') throw unreadable();
  const read=await (reader??=loadReader(process.platform).catch(()=>{throw unreadable();}));
  signal.throwIfAborted();
  return read(path,signal,visibleFrom);
}
