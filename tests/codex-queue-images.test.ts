import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexQueueImageMatcher } from '../src/server/codex-queue-images.js';

const roots:string[]=[];
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
const url=(bytes:Buffer,mime='png')=>`data:image/${mime};base64,${bytes.toString('base64')}`;
async function imageFile(bytes:Buffer){const root=await mkdtemp(join(tmpdir(),'butler-queue-image-'));roots.push(root);const path=join(root,'original.png');await writeFile(path,bytes);return path;}

describe('Codex queue image equivalence',()=>{
  it('recognizes lossless re-encoding but rejects a replacement image and a single altered pixel',async()=>{
    const original=await sharp({create:{width:20,height:16,channels:4,background:'#eac987'}}).png().toBuffer();
    const path=await imageFile(original),matcher=new CodexQueueImageMatcher();
    const reencoded=await sharp(original).webp({lossless:true}).toBuffer();
    expect(await matcher.matches(path,url(reencoded,'webp'))).toBe(true);
    const {data,info}=await sharp(original).raw().toBuffer({resolveWithObject:true});data[0]--;
    const changed=await sharp(data,{raw:info}).png().toBuffer();
    expect(await matcher.matches(path,url(changed))).toBe(false);
    expect(await matcher.matches(path,url(await sharp(original).negate().png().toBuffer()))).toBe(false);
  });

  it('matches the exact 2048 Triangle resampling rather than a visual similarity score',async()=>{
    // Golden values: alternating black/white rows at scale 1/2. The clipped
    // first/last Triangle kernels yield 109/146; interior rows round to 128.
    const raw=Buffer.alloc(4*4096*4);
    for(let y=0;y<4096;y++)for(let x=0;x<4;x++){const i=(y*4+x)*4;raw.fill(y%2?255:0,i,i+3);raw[i+3]=255;}
    const original=await sharp(raw,{raw:{width:4,height:4096,channels:4}}).png().toBuffer();
    const down=Buffer.alloc(2*2048*4);
    for(let y=0;y<2048;y++)for(let x=0;x<2;x++){const i=(y*2+x)*4;down.fill(y===0?109:y===2047?146:128,i,i+3);down[i+3]=255;}
    const resized=await sharp(down,{raw:{width:2,height:2048,channels:4}}).png().toBuffer();
    const path=await imageFile(original),matcher=new CodexQueueImageMatcher();
    expect(await matcher.matches(path,url(resized))).toBe(true);
    down[80]--;const changed=await sharp(down,{raw:{width:2,height:2048,channels:4}}).png().toBuffer();
    expect(await matcher.matches(path,url(changed))).toBe(false);
  });

  it('invalidates a cached match when the original file changes and never fetches remote URLs',async()=>{
    const first=await sharp({create:{width:5,height:7,channels:4,background:'red'}}).png().toBuffer();
    const second=await sharp({create:{width:5,height:7,channels:4,background:'blue'}}).png().toBuffer();
    const path=await imageFile(first),matcher=new CodexQueueImageMatcher();
    expect(await matcher.matches(path,url(first))).toBe(true);
    await writeFile(path,second);expect(await matcher.matches(path,url(first))).toBe(false);
    expect(await matcher.matches(path,'https://example.com/image.png')).toBe(false);
    expect(await matcher.matches(path,'data:image/png;base64,broken')).toBe(false);
    expect(await matcher.matches('/missing/image.png',url(first))).toBe(false);
  });

  it('rejects oversized decoded images and arbitrary image crops',async()=>{
    const huge=await sharp({create:{width:3000,height:3000,channels:4,background:'white'}}).png().toBuffer();
    const path=await imageFile(huge),matcher=new CodexQueueImageMatcher();
    expect(await matcher.matches(path,url(huge))).toBe(false);
    const small=await sharp({create:{width:40,height:30,channels:4,background:'white'}}).png().toBuffer();
    expect(await matcher.matches(await imageFile(small),url(await sharp(small).extract({left:0,top:0,width:20,height:30}).png().toBuffer()))).toBe(false);
  });
});
