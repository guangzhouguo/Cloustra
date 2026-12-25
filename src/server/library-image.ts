import {observeWorker, type RuntimeObserver} from './document-runtime.js';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import sharp from './image-codec.js';
import {libraryImageFormat,LIBRARY_IMAGE_LIMIT,LIBRARY_IMAGE_PIXELS} from '../shared/host-library.js';

const exec=promisify(execFile);
const fail=(status:number,message:string)=>Object.assign(Error(message),{status});
const raster=(b:Buffer)=>sharp(b,{limitInputPixels:LIBRARY_IMAGE_PIXELS,failOn:'warning'});
const signature=(b:Buffer)=>b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))?'png':
 b[0]===255&&b[1]===216&&b[2]===255?'jpeg':b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP'?'webp':undefined;
// Preserve resolution/colour declarations byte-for-byte. Do not silently
// discard unknown private chunks (including attachments and animation frames).
const pngMetadata=new Set(['pHYs','sRGB','gAMA','cHRM']);
function pngChunks(b:Buffer){
 const chunks:{tag:string;bytes:Buffer}[]=[];
 let p=8;while(p+12<=b.length){
  const n=b.readUInt32BE(p),tag=b.toString('ascii',p+4,p+8);
  if(n>b.length-p-12||chunks.length>65536)break;
  chunks.push({tag,bytes:b.subarray(p,p+n+12)});p+=n+12;
  if(tag==='IEND'&&p===b.length&&n===0)return chunks;
 }
 throw fail(415,'PNG 数据不完整，或含有不受支持的附加数据。');
}
function originalPngMetadata(b:Buffer){
 const parts=pngChunks(b);
 for(const {tag,bytes} of parts){
  if(['acTL','fcTL','fdAT'].includes(tag))throw fail(415,'不能把动画覆盖成静态图片。');
  if(!pngMetadata.has(tag)&&!['IHDR','PLTE','tRNS','IDAT','IEND'].includes(tag))throw fail(415,'PNG 包含不能安全回写的附加数据。');
  if(tag==='gAMA'&&(bytes.length!==16||Math.abs(bytes.readUInt32BE(8)-45455)>5))throw fail(415,'PNG 使用非 sRGB 伽马值。');
  if(tag==='cHRM'&&(bytes.length!==44||[31270,32900,64000,33000,30000,60000,15000,6000].some((n,i)=>Math.abs(bytes.readUInt32BE(8+4*i)-n)>5)))throw fail(415,'PNG 使用非 sRGB 色度。');
 }
 return parts.filter(p=>pngMetadata.has(p.tag)).map(p=>p.bytes);
}
function jfifHeader(b:Buffer){
 // Keep a standard JFIF pixel density/aspect ratio, decline custom JPEG APP
 // segments (EXIF, MPO, embedded thumbnails, alternate gain maps, etc).
 let p=2,jfif:Buffer|undefined;
 while(p+4<=b.length&&b[p]===255){
  while(p+1<b.length&&b[p+1]===255)p++;
  const code=b[p+1];if(code===0xda)return jfif;
  const len=b.readUInt16BE(p+2);if(len<2||len>b.length-p-2)break;
  if(code>=0xe0&&code<=0xef||code===0xfe){
   if(code!==0xe0||len!==16||b.toString('ascii',p+4,p+9)!=='JFIF\0'||b[p+16]!==0||b[p+17]!==0||jfif)
    throw fail(415,'JPEG 含有不能安全回写的元数据或缩略图。');
   jfif=b.subarray(p,p+2+len);
  }
  p+=2+len;
 }
 throw fail(415,'JPEG 文件头不完整。');
}
export async function inspectLibraryImage(bytes:Buffer,name:string){
 const format=libraryImageFormat(name);
 if(!format||signature(bytes)!==format)throw fail(415,'图片内容与文件扩展名不一致。');
 if(bytes.length>LIBRARY_IMAGE_LIMIT)throw fail(413,'图片超过 50 MiB，无法直接编辑。');
 const m=await raster(bytes).metadata().catch(()=>{throw fail(415,'图片无法解码或超过 2500 万像素。');});
 if(format==='png')originalPngMetadata(bytes);
 if(format==='jpeg')jfifHeader(bytes);
 if(m.format!==format||(m.pages??1)!==1||m.delay||m.loop!==undefined)
  throw fail(415,'仅支持静态 PNG、JPEG 和 WebP；动画不能编辑原件。');
 if((m.orientation??1)!==1||m.depth!=='uchar'||m.space!=='srgb'||m.hasProfile||m.gainMap||m.exif||m.iptc||m.xmp||m.tifftagPhotoshop||m.comments?.length)
  throw fail(415,'此图片含有暂不能保真的方向、元数据、色彩配置或高位深；请保留原件并另存普通 RGB 图片。');
 if(m.width*m.height>LIBRARY_IMAGE_PIXELS)throw fail(413,'图片超过 2500 万像素。');
 return {format,width:m.width,height:m.height,hasAlpha:m.hasAlpha,density:m.density};
}
export async function saveLibraryImage(source:Buffer,canvas:Buffer,name:string,options:{directory:string;python:string;script:string;onRuntime?:RuntimeObserver}){
 const original=await inspectLibraryImage(source,name);
 if(canvas.length>LIBRARY_IMAGE_LIMIT)throw fail(413,'画布超过 50 MiB。');
 const {format,width,height}=original;
 let raw:Buffer;
 if(canvas.toString('ascii',0,4)==='8BPS'){
  const dir=await mkdtemp(join(options.directory,'.image-'));
  try{
   const file=join(dir,'canvas.psd');await writeFile(file,canvas,{mode:0o600});
   try{
    const job=exec(options.python,[options.script,file,'--original',String(width),String(height)],{encoding:'buffer',timeout:30000,maxBuffer:width*height*4+1024});
    observeWorker(job.child,'layeredImages',options.onRuntime);
    raw=(await job).stdout;
   }
   catch{throw fail(422,'画布没有可安全写回的 RGB 合成像素，或尺寸已改变。');}
   if(raw.length!==width*height*4)throw fail(422,'画布像素数据不完整。');
  }finally{await rm(dir,{recursive:true,force:true});}
 }else{
  const type=signature(canvas);
  if(!type||(type!=='png'&&type!==format))throw fail(415,'请提供当前画布的 PNG 或原格式图片。');
  const meta=await inspectLibraryImage(canvas,'canvas.'+type);
  if(meta.width!==width||meta.height!==height)throw fail(409,'画布尺寸已改变，不能覆盖原图。');
  try{raw=await raster(canvas).ensureAlpha().raw().toBuffer();}catch{throw fail(415,'画布像素无法完整读取。');}
 }
 const pipeline=sharp(raw,{raw:{width,height,channels:4}});
 // JPEG cannot encode transparency. Refuse instead of silently replacing it with black/white.
 if(format==='jpeg'){for(let i=3;i<raw.length;i+=4)if(raw[i]!==255)throw fail(415,'JPEG 不支持透明像素。请填充背景后保存。');}
 let result=await(format==='jpeg'?pipeline.removeAlpha().jpeg({quality:100,chromaSubsampling:'4:4:4'}):
  format==='webp'?pipeline.webp({lossless:true,exact:true}):pipeline.png()).toBuffer();
 if(format==='png'){
  const parts=pngChunks(result);
  result=Buffer.concat([result.subarray(0,8),parts[0].bytes,...originalPngMetadata(source),...parts.slice(1).filter(p=>!pngMetadata.has(p.tag)).map(p=>p.bytes)]);
 }else if(format==='jpeg'){
  const jfif=jfifHeader(source),outputJfif=jfifHeader(result);
  if(outputJfif&&outputJfif.byteOffset!==result.byteOffset+2)throw fail(422,'JPEG 编码结果不能安全保留分辨率。');
  result=Buffer.concat([result.subarray(0,2),...(jfif?[jfif]:[]),result.subarray(2+(outputJfif?.length??0))]);
 }
 if(result.length>LIBRARY_IMAGE_LIMIT)throw fail(413,'编辑后的图片超过 50 MiB。');
 return result;
}
