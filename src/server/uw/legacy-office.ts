import {realpath,stat} from 'node:fs/promises';
import {dirname,join,basename} from 'node:path';
import {homedir} from 'node:os';
const failure=(status:number,message:string)=>Object.assign(new Error(message),{status});

/** Read only a bounded CFB directory. Never execute or load an embedded object. */
export function inspectLegacyWord(bytes:Buffer):void{inspectLegacyDocument(bytes,'doc');}
export function inspectLegacyDocument(bytes:Buffer,kind:'doc'|'ppt'):void{
 const invalid=()=>failure(415,kind==='doc'?'此 DOC 文件格式无效，请用 Word 或 WPS 重新保存后打开。':'此 PPT 文件格式无效，请用 PowerPoint 或 WPS 重新保存后打开。');
 const required=kind==='doc'?'worddocument':'powerpoint document';
 if(bytes.length>50*1024*1024)throw failure(413,'仅支持不超过 50 MB 的 Office 文件。');
 if(bytes.length<512||!bytes.subarray(0,8).equals(Buffer.from('d0cf11e0a1b11ae1','hex'))||bytes.readUInt16LE(28)!==0xfffe)throw invalid();
 const major=bytes.readUInt16LE(26),shift=bytes.readUInt16LE(30);
 if(!(major===3&&shift===9||major===4&&shift===12))throw invalid();
 const sectorSize=2**shift,count=Math.floor(bytes.length/sectorSize)-1;
 if(count<1||bytes.length%sectorSize)throw invalid();
 const sector=(id:number)=>{if(id>=count)throw invalid();return bytes.subarray((id+1)*sectorSize,(id+2)*sectorSize);};
 const fatIds:number[]=[];const add=(block:Buffer,limit:number)=>{for(let i=0;i<limit;i+=4){const id=block.readUInt32LE(i);if(id!==0xffffffff)fatIds.push(id);}};
 add(bytes.subarray(76,512),436);
 let difat=bytes.readUInt32LE(68);const seenDifat=new Set<number>();
 for(let i=0;i<bytes.readUInt32LE(72);i++){
  if(seenDifat.has(difat)||seenDifat.size>=count)throw invalid();seenDifat.add(difat);
  const block=sector(difat);add(block,sectorSize-4);difat=block.readUInt32LE(sectorSize-4);
 }
 if(fatIds.length!==bytes.readUInt32LE(44)||fatIds.length>count||new Set(fatIds).size!==fatIds.length)throw invalid();
 const fat=fatIds.map(sector),next=(id:number)=>{const position=id*4,block=fat[Math.floor(position/sectorSize)];if(!block)throw invalid();return block.readUInt32LE(position%sectorSize);};
 let directory=bytes.readUInt32LE(48),found=false;const seen=new Set<number>();
 while(directory!==0xfffffffe){
  if(seen.has(directory)||seen.size>=count)throw invalid();seen.add(directory);const block=sector(directory);
  for(let i=0;i<sectorSize;i+=128){
   if(block[i+66]===0)continue;const length=block.readUInt16LE(i+64);
   if(length<2||length>64||length%2)throw invalid();const name=block.subarray(i,i+length-2).toString('utf16le').toLowerCase();
   if(name===required&&block[i+66]===2)found=true;
   if(name==='macros'||name==='vba'||name==='_vba_project')throw failure(415,kind==='ppt'?'此 PPT 含有宏，请另存为不含宏的演示文稿后打开。':'此 DOC 含有宏，请另存为不含宏的 Word 文档后打开。');
  }
  directory=next(directory);
 }
 if(!found)throw invalid();
}
/** Legacy binary fields are confined to an OS sandbox, with no network or personal-file reads. */
export async function legacyOfficeSandbox(command:string,work:string):Promise<{command:string;prefix:string[]}>{
 const root=await realpath(work),configured=await realpath(command);
 if(process.platform==='linux'){
  let sandbox:string;try{sandbox=await realpath('/usr/bin/bwrap');}catch{throw failure(503,'旧版 Office 预览需要安装 bubblewrap 文档转换隔离组件。');}
  // A private root and namespaces expose only system runtime files and the
  // copied working input. No host home, network, display or D-Bus is inherited.
  const prefix=['--die-with-parent','--new-session','--unshare-all','--clearenv'];
  for(const path of ['/usr','/bin','/sbin','/lib','/lib64','/etc']){try{await realpath(path);prefix.push('--ro-bind',path,path);}catch{/* Optional system runtime directory. */}}
  const bundled=await realpath(join(dirname(configured),'../../native/libreoffice-headless/libreoffice/program/soffice')).catch(()=>undefined);
  const runtime=bundled??configured;
  if(!['/usr/','/bin/','/sbin/'].some(path=>runtime.startsWith(path))){
   const program=dirname(runtime),office=dirname(program);
   if(basename(program)!=='program'||!(await stat(join(program,'soffice.bin')).catch(()=>undefined))?.isFile()||!(await stat(join(office,'share/registry')).catch(()=>undefined))?.isDirectory())throw failure(503,'Linux DOC 隔离需要系统 LibreOffice 或完整的独立 LibreOffice 运行时。');
   // Expose only runtime code and resources, never the caller's home or cache.
   for(const name of ['program','share','presets']){const path=join(office,name);if((await stat(path).catch(()=>undefined))?.isDirectory())prefix.push('--ro-bind',path,path);}
  }
  prefix.push('--proc','/proc','--dev','/dev','--tmpfs','/tmp','--tmpfs',dirname(root),'--bind',root,root,'--remount-ro',dirname(root),'--remount-ro','/','--remount-ro','/dev','--chdir',root,'--setenv','HOME',root,'--setenv','TMPDIR',root,'--setenv','PATH','/usr/bin:/bin','--setenv','LANG','C.UTF-8','--',runtime);
  return {command:sandbox,prefix};
 }
 if(process.platform!=='darwin')throw failure(503,'此平台尚无旧版 Office 文档转换隔离组件。');
 // The bundled runtime exposes a shell launcher beside its native app. Invoke
 // that app directly so the sandbox grants only its resources, not a home tree.
 const bundled=await realpath(join(dirname(configured),'../../native/libreoffice-headless/libreoffice/LibreOfficeDev.app/Contents/MacOS/soffice')).catch(()=>undefined);
 const runtime=bundled??configured;
 const app=runtime.includes('.app/')?runtime.slice(0,runtime.indexOf('.app/')+4):dirname(runtime);
 return macOfficeSandbox(runtime,root,[app]);
}

/** Only the conversion scratch directory is writable. Extra read roots are engine resources. */
export function macOfficeSandbox(runtime:string,root:string,resources:string[]){
 const literal=(s:string)=>JSON.stringify(s);
 const readRoots=['/System','/Library','/usr','/bin','/sbin','/private/var/db','/private/etc','/dev',root,...resources,join(homedir(),'Library/Fonts')];
 const profile=`(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(deny network-inbound (local ip "*:*"))(deny file-read-data (require-not (require-any (vnode-type DIRECTORY) ${readRoots.map(p=>`(subpath ${literal(p)})`).join(' ')})))(deny file-write* (require-all (vnode-type REGULAR-FILE) (require-not (subpath ${literal(root)}))))`;
 return {command:'/usr/bin/sandbox-exec',prefix:['-p',profile,runtime]};
}
