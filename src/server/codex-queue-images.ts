import { constants, type Stats } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import sharp from './image-codec.js';

const MAX_BYTES=20*1024*1024,MAX_PIXELS=8_000_000,CACHE_SIZE=32;
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
function dataBytes(value:string):Buffer|null {
  if(value.length>Math.ceil(MAX_BYTES/3)*4+100)return null;
  const match=/^data:image\/(?:png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if(!match||match[1].length%4)return null;
  const bytes=Buffer.from(match[1],'base64');
  return bytes.length<=MAX_BYTES&&bytes.toString('base64')===match[1]?bytes:null;
}
const fingerprint=(s:Stats)=>`${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
async function decode(bytes:Buffer) {
  const image=sharp(bytes,{limitInputPixels:MAX_PIXELS,failOn:'warning',ignoreIcc:true});
  const metadata=await image.metadata();
  if(!metadata.width||!metadata.height||metadata.width*metadata.height>MAX_PIXELS||(metadata.pages??1)!==1
    ||(metadata.orientation??1)!==1)throw new Error('Unsupported image');
  const decoded=await image.toColourspace('srgb').ensureAlpha().raw({depth:'uchar'}).toBuffer({resolveWithObject:true});
  if(decoded.info.channels!==4)throw new Error('Unsupported pixels');
  return decoded;
}
const f=Math.fround;
function triangleWeights(source:number,target:number) {
  const ratio=f(source/target),scale=Math.max(ratio,1);
  return Array.from({length:target},(_,position)=>{
    const center=f(f(position+.5)*ratio),first=Math.max(0,Math.floor(f(center-scale))),last=Math.min(source,Math.ceil(f(center+scale)));
    const midpoint=f(center-.5),weights:number[]=[];let sum=0;
    for(let i=first;i<last;i++){const weight=Math.max(0,f(1-Math.abs(f(f(i-midpoint)/scale))));weights.push(weight);sum=f(sum+weight);}
    return {first,weights:weights.map(weight=>f(weight/sum))};
  });
}
/** Exact image-rs Triangle arithmetic used by Codex; no perceptual tolerance. */
function triangleMatches(source:Buffer,width:number,height:number,actual:Buffer,targetWidth:number,targetHeight:number):boolean {
  const ys=triangleWeights(height,targetHeight),xs=triangleWeights(width,targetWidth),row=new Float32Array(width*4);
  // One intermediate row bounds memory even for tall source screenshots.
  for(let y=0;y<targetHeight;y++){
    const yw=ys[y];
    for(let x=0;x<width;x++)for(let c=0;c<4;c++){
      let value=0;for(let j=0;j<yw.weights.length;j++)value=f(value+f(source[((yw.first+j)*width+x)*4+c]*yw.weights[j]));
      row[x*4+c]=value;
    }
    for(let x=0;x<targetWidth;x++)for(let c=0;c<4;c++){
      const xw=xs[x];let value=0;
      for(let j=0;j<xw.weights.length;j++)value=f(value+f(row[(xw.first+j)*4+c]*xw.weights[j]));
      if(Math.max(0,Math.min(255,Math.round(value)))!==actual[(y*targetWidth+x)*4+c])return false;
    }
  }
  return true;
}

/** Proves a private submitted image and native queue image have identical pixels.
 * Only the exact default 2048px Codex downscale is accepted. Unsupported/lossy
 * conversions stay read-only unless queue/add itself supplied their snapshot.
 */
export class CodexQueueImageMatcher {
  private cache=new Map<string,Promise<boolean>>();
  private chain:Promise<unknown>=Promise.resolve();
  async matches(source:string,nativeDataUrl:string):Promise<boolean> {
    if(!nativeDataUrl.startsWith('data:')||nativeDataUrl.length>Math.ceil(MAX_BYTES/3)*4+100)return false;
    try {
      let signature:string,expectedFingerprint:string|undefined;
      if(source.startsWith('data:')){if(!dataBytes(source))return false;signature=hash(source);}
      else {
        if(!isAbsolute(source)||source.length>4096||/[\u0000-\u001f\u007f]/u.test(source))return false;
        const info=await stat(source);if(!info.isFile()||info.size>MAX_BYTES)return false;
        expectedFingerprint=fingerprint(info);signature=`${source}:${expectedFingerprint}`;
      }
      const key=hash(`${signature}:${hash(nativeDataUrl)}`),cached=this.cache.get(key);
      if(cached)return cached;
      const result=this.chain.then(async()=>{
        const actualBytes=dataBytes(nativeDataUrl);if(!actualBytes)return false;
        let originalBytes:Buffer;
        if(source.startsWith('data:'))originalBytes=dataBytes(source)!;
        else {
          const handle=await open(source,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
          try {
            const info=await handle.stat();if(!info.isFile()||info.size>MAX_BYTES||fingerprint(info)!==expectedFingerprint)return false;
            originalBytes=Buffer.alloc(info.size);let read=0;
            while(read<originalBytes.length){const part=await handle.read(originalBytes,read,originalBytes.length-read,read);if(!part.bytesRead)return false;read+=part.bytesRead;}
            if(fingerprint(await handle.stat())!==expectedFingerprint)return false;
          } finally {await handle.close();}
        }
        const original=await decode(originalBytes),actual=await decode(actualBytes);
        const {width,height}=original.info,{width:targetWidth,height:targetHeight}=actual.info;
        if(width===targetWidth&&height===targetHeight)return original.data.equals(actual.data);
        const scale=Math.min(1,2048/Math.max(width,height));
        if(scale===1||Math.round(width*scale)!==targetWidth||Math.round(height*scale)!==targetHeight)return false;
        return triangleMatches(original.data,width,height,actual.data,targetWidth,targetHeight);
      }).catch(()=>false);
      this.chain=result;this.cache.set(key,result);
      while(this.cache.size>CACHE_SIZE)this.cache.delete(this.cache.keys().next().value!);
      return result;
    } catch{return false;}
  }
}
