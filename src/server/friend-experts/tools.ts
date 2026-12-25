import {open,realpath,lstat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {isAbsolute,relative,resolve,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {z} from 'zod';
const fail=(text:string)=>Object.assign(Error(text),{status:403});
export const expertReadSchema=z.object({root:z.number().int().nonnegative(),path:z.string().min(1).max(4096),offset:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),bytes:z.number().int().min(1).max(65536).default(32768)}).strict();
export const expertArtifactSchema=z.object({name:z.string().regex(/^[^/\\\u0000-\u001f]{1,120}\.(?:md|txt|json|csv)$/i),text:z.string().max(128*1024)}).strict();
export const expertTools=[
 {name:'read_file',description:'Read a UTF-8 chunk from a recipient-authorized root. Relative paths only. Credentials, hidden files, symlink escapes and host internals are inaccessible. nextOffset pages a large file.',input_schema:{type:'object',properties:{root:{type:'integer',minimum:0},path:{type:'string'},offset:{type:'integer',minimum:0},bytes:{type:'integer',minimum:1,maximum:65536}},required:['root','path'],additionalProperties:false}},
 {name:'create_artifact',description:'Create a Markdown, text, JSON or CSV result in the recipient-selected Session Magic Space. Does not execute code or write arbitrary host files.',input_schema:{type:'object',properties:{name:{type:'string'},text:{type:'string'}},required:['name','text'],additionalProperties:false}},
];
export function pathWithin(root:string,path:string){const r=relative(root,path);return r===''||r!=='..'&&!r.startsWith('..'+sep)&&!isAbsolute(r);}
export function expertPrivatePath(path:string){const p=path.replaceAll('\\','/');return /(?:^|\/)(?:\.ssh|\.gnupg|\.aws|\.azure|\.codex|\.claude|\.config\/(?:gcloud|gh|google-chrome|chromium)|\.local\/share\/keyrings)(?:\/|$)/i.test(p)||/\/Library\/(?:Keychains|Cookies|Safari|Application Support\/(?:Google\/Chrome|Chromium)|Containers\/com\.apple\.Safari)(?:\/|$)/i.test(p)||/\/AppData\/(?:Local|Roaming)\/(?:Google\/Chrome|Microsoft\/(?:Credentials|Protect))(?:\/|$)/i.test(p);}
export class ExpertFiles {
 private scans=new Map<string,boolean>();
 constructor(private roots:string[],private protectedRoots:string[]=[]){}
 async read(input:unknown){const v=expertReadSchema.parse(input),root=this.roots[v.root];if(!root||isAbsolute(v.path)||v.path.includes('\\')||v.path.split('/').some(p=>p==='..'||p.startsWith('.')||/^(?:id_rsa|id_ed25519|credentials|secrets?|keychain)(?:\.|$)/i.test(p))||/\.(?:key|pem|p12|pfx)$/i.test(v.path))throw fail('文件不在专家获准读取的范围。');
  const base=await realpath(root),wanted=resolve(base,v.path),actual=await realpath(wanted);if(expertPrivatePath(actual)||!pathWithin(base,actual)||this.protectedRoots.some(root=>pathWithin(root,actual)))throw fail('文件位于受保护目录或链接越过授权范围。');
  const before=await lstat(actual);if(!before.isFile())throw fail('只能读取普通文件。');const file=await open(actual,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{const stat=await file.stat();if(!stat.isFile()||stat.dev!==before.dev||stat.ino!==before.ino||!pathWithin(base,await realpath(wanted)))throw fail('文件位置已改变，请重新核对。');
   // Check the entire file before exposing any byte range. Redacting only the
   // requested chunk would allow a caller to reconstruct a secret via offsets.
   const fingerprint=[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');let sensitive=this.scans.get(fingerprint);
   if(sensitive===undefined){const probe=Buffer.alloc(65536);let position=0,carry='';sensitive=false;for(;;){const r=await file.read(probe,0,probe.length,position);if(!r.bytesRead)break;position+=r.bytesRead;const chunk=probe.subarray(0,r.bytesRead);if(chunk.includes(0))throw fail('此工具只读取 UTF-8 文本。');const text=carry+chunk.toString('utf8');if(/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-|gh[pousr]_|xox[baprs]-)[A-Za-z0-9_-]{8,}|\bBearer\s+[^\s"']+|(?:api[_-]?key|password|secret|(?:(?:access|refresh)[_-]?)?token)["']?\s*[:=]/i.test(text)){sensitive=true;break;}carry=text.slice(-512);}
    if(this.scans.size>=256)this.scans.delete(this.scans.keys().next().value!);this.scans.set(fingerprint,sensitive);
   }
   if(sensitive)throw fail('文件含疑似凭据，正文未提供；请使用脱敏副本。');
   const buffer=Buffer.alloc(v.bytes);const {bytesRead}=await file.read(buffer,0,buffer.length,v.offset),raw=buffer.subarray(0,bytesRead);if(raw.includes(0))throw fail('此工具只读取 UTF-8 文本，请通过 Session 文件界面处理二进制文件。');
   const after=await file.stat();if(after.size!==stat.size||after.mtimeMs!==stat.mtimeMs||after.ctimeMs!==stat.ctimeMs)throw fail('读取期间文件发生变化，未提供内容，请重试。');const text=raw.toString('utf8');
   return {text,offset:v.offset,nextOffset:v.offset+bytesRead,eof:v.offset+bytesRead>=stat.size,chunkSha256:createHash('sha256').update(raw).digest('hex')};
  }finally{await file.close();}
 }
}
