import {constants} from 'node:fs';
import {open,realpath} from 'node:fs/promises';
import {isAbsolute,join,relative,resolve} from 'node:path';
export interface HistorySegment {id:string;end:number;depth:number}
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const inside=(root:string,path:string)=>{const p=relative(root,path);return p!==''&&p!=='..'&&!p.startsWith('../')&&!isAbsolute(p);};
/** Native forks store a bounded reference to their parent's immutable prefix.
 * Read only the first metadata record, never replay or modify native rollouts. */
export async function codexHistorySegments(home:string,id:string,pathFor:(id:string)=>unknown):Promise<HistorySegment[]>{
 const segments:HistorySegment[]=[],seen=new Set<string>();let end=Number.MAX_SAFE_INTEGER;
 const realHome=await realpath(home);
 for(let depth=0;depth<32;depth++){
  if(seen.has(id))throw Error('Cyclic Codex history base');seen.add(id);segments.push({id,end,depth});
  const path=pathFor(id);if(typeof path!=='string'||!path)return segments;
  let target:string;
  try{target=await realpath(resolve(home,path));}catch{return segments;}
  if(![join(realHome,'sessions'),join(realHome,'archived_sessions')].some(root=>inside(root,target)))throw Error('Invalid history metadata path');
  const file=await open(target,constants.O_RDONLY|constants.O_NOFOLLOW);let line:Buffer|undefined;
  try{
   if(!(await file.stat()).isFile())throw Error('Invalid history metadata file');
   const chunks:Buffer[]=[];let size=0;
   while(size<1024*1024){const chunk=Buffer.alloc(8192);const {bytesRead}=await file.read(chunk);if(!bytesRead)break;const bytes=chunk.subarray(0,bytesRead),newline=bytes.indexOf(10);chunks.push(newline<0?bytes:bytes.subarray(0,newline));size+=bytesRead;if(newline>=0){line=Buffer.concat(chunks);break;}}
  }finally{await file.close();}
  if(!line)throw Error('History metadata exceeds read limit');
  let record:any;try{record=JSON.parse(line.toString('utf8'));}catch{return segments;}
  if(record?.type!=='session_meta')return segments;
  const meta=record.payload;if(meta?.id!==id)throw Error('Mismatched history metadata');
  const base=meta.history_base;if(base==null)return segments;
  if(!uuid.test(base.thread_id??'')||!Number.isSafeInteger(base.end_ordinal_exclusive)||base.end_ordinal_exclusive<0||meta.forked_from_id!==base.thread_id||meta.forked_from_ordinal_exclusive!==base.end_ordinal_exclusive)throw Error('Unsupported history base');
  id=base.thread_id;end=base.end_ordinal_exclusive;
 }
 throw Error('History ancestry exceeds read limit');
}
