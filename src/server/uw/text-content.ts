import {z} from 'zod';
import {MAX_DOCUMENT_REVISION} from '../../shared/document-history.js';
const failure=(status:number,message:string)=>Object.assign(new Error(message),{status});
const control=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
export const textSaveSchema=z.object({requestId:z.string().uuid(),revision:z.number().int().min(0).max(MAX_DOCUMENT_REVISION),text:z.string().refine(text=>!control.test(text),'文本含有非文本字符。')}).strict();
export function decodeText(bytes:Buffer){
 const encoding=bytes[0]===0xff&&bytes[1]===0xfe?'UTF-16LE':bytes[0]===0xfe&&bytes[1]===0xff?'UTF-16BE':'UTF-8';
 const bom=encoding!=='UTF-8'||bytes.subarray(0,3).equals(Buffer.from([0xef,0xbb,0xbf]));
 let text:string;try{text=new TextDecoder(encoding.toLowerCase(),{fatal:true}).decode(bytes);}catch{throw failure(415,'文本编码无法识别，请先转为 UTF-8；原文件未修改。');}
 if(control.test(text))throw failure(415,'文件含有二进制控制字符，不能作为文本编辑。');
 const newline=text.includes('\r\n')?'\r\n':text.includes('\r')?'\r':'\n';
 const normalized=text.replace(/\r\n?/g,'\n');
 return {text:normalized,encoding,bom,newline};
}
export function encodeText(text:string,format:ReturnType<typeof decodeText>){
 const normalized=text.replace(/\r\n?/g,'\n').replace(/\n/g,format.newline);
 let bytes=Buffer.from(normalized,format.encoding==='UTF-8'?'utf8':'utf16le');
 if(format.encoding==='UTF-16BE')bytes=bytes.swap16();
 if(format.bom)bytes=Buffer.concat([Buffer.from(format.encoding==='UTF-8'?[0xef,0xbb,0xbf]:format.encoding==='UTF-16LE'?[0xff,0xfe]:[0xfe,0xff]),bytes]);
 return bytes;
}

/** Immutable/version-addressed reads are paged; the edit-body budget is separate. */
export async function readTextSlice(path:string,offset=0){
 const {open}=await import('node:fs/promises'),{constants}=await import('node:fs');
 if(!Number.isSafeInteger(offset)||offset<0)throw failure(400,'文本位置无效。');
 const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const before=await handle.stat();if(!before.isFile())throw failure(400,'请选择普通文本文件。');if(offset>before.size)throw failure(400,'文本位置超出文件。');
  const header=Buffer.alloc(3);await handle.read(header,0,3,0);const encoding=header[0]===0xff&&header[1]===0xfe?'UTF-16LE':header[0]===0xfe&&header[1]===0xff?'UTF-16BE':'UTF-8',wide=encoding!=='UTF-8';
  if(wide&&offset%2)throw failure(400,'文本位置必须位于字符边界。');
  const size=Math.min(256*1024+4,before.size-offset),buffer=Buffer.alloc(size);let received=0;while(received<size){const part=await handle.read(buffer,received,size-received,offset+received);if(!part.bytesRead)break;received+=part.bytesRead;}if(received!==size)throw failure(409,'文件读取时发生变化。');
  const unit=(at:number)=>encoding==='UTF-16LE'?buffer.readUInt16LE(at):buffer.readUInt16BE(at);
  if(offset&&size&&(!wide?(buffer[0]&0xc0)===0x80:size>=2&&unit(0)>=0xdc00&&unit(0)<=0xdfff))throw failure(400,'文本位置必须位于字符边界。');
  let length=Math.min(256*1024,size);if(offset+length<before.size){if(wide){length-=length%2;if(length>=2&&unit(length-2)>=0xd800&&unit(length-2)<=0xdbff)length-=2;}else while(length>0&&(buffer[length]&0xc0)===0x80)length--;}
  const decode=()=>{try{return new TextDecoder(encoding.toLowerCase(),{fatal:true,ignoreBOM:offset!==0}).decode(buffer.subarray(0,length));}catch{throw failure(415,'文本编码无法识别，请先转为 UTF-8；原文件未修改。');}};
  let text=decode();if(offset+length<before.size&&text.endsWith('\r')){length-=wide?2:1;text=decode();}
  if(control.test(text))throw failure(415,'文件含有二进制控制字符，不能作为文本查看。');const after=await handle.stat();if(before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw failure(409,'文件读取时发生变化。');
  return {text:text.replace(/\r\n?/g,'\n'),encoding,offset,totalBytes:before.size,...(offset+length<before.size?{nextOffset:offset+length}:{})};
 }finally{await handle.close();}
}
