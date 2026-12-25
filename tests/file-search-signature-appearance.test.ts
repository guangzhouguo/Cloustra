import sharp from 'sharp';
import {describe, expect, it} from 'vitest';
import {signatureAppearance} from '../src/server/file-search-signature-appearance.js';

const curves = '<g fill="none" stroke="#172e58" stroke-linecap="round" stroke-width="2.3">'+
  '<path d="M24 66 C36 61 48 18 41 28 S36 79 55 55 C85 8 49 71 74 56 Q90 38 82 60 C88 70 94 48 106 55"/>'+
  '<path d="M90 76 Q115 66 148 65 Q127 56 132 42 C159 18 135 80 157 54 Q166 46 174 53 C181 61 187 51 199 48"/>'+
  '<path d="M60 83 Q102 73 162 76"/></g>';
function raster(content: string, background: string | null = 'white', jpeg = false) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="112">'+
    (background ? '<rect width="100%" height="100%" fill="'+background+'"/>' : '') + content + '</svg>';
  const image=sharp(Buffer.from(svg));
  return (jpeg ? image.jpeg({quality:85}) : image.png()).toBuffer();
}

describe('local signature appearance clues', () => {
  it('keeps curved sparse strokes on white, light paper and transparent backgrounds', async () => {
    const samples=await Promise.all([raster(curves),raster(curves,'#e9e6db',true),raster(curves,null)]);
    for (const sample of samples) expect(await signatureAppearance(sample)).toBe('ink_like');
  });
  it('composites invisible RGB against white before measuring', async () => {
    const raw=Buffer.alloc(96*64*4,0);
    for(let i=0;i<raw.length;i+=4) { raw[i]=5; raw[i+1]=18; raw[i+2]=77; }
    const invisible=await sharp(raw,{raw:{width:96,height:64,channels:4}}).png().toBuffer();
    expect(await signatureAppearance(invisible)).toBe('other');
  });
  it('rejects blank paper, lines, grids, solid icons, and aligned printed glyphs', async () => {
    const horizontal='<path fill="none" stroke="black" stroke-width="2" d="M20 20H210 M20 51H210 M20 84H210"/>';
    const grid=horizontal+'<path fill="none" stroke="black" stroke-width="2" d="M20 20V84 M68 20V84 M125 20V84 M210 20V84"/>';
    const glyph=(x:number,y:number) => '<path d="M'+x+' '+y+'v12h2v-5h4v5h2v-12h-2v5h-4v-5z"/>';
    const line=Array.from({length:15},(_,i)=>glyph(20+i*13,36)).join('');
    const dense=line+Array.from({length:15},(_,i)=>glyph(20+i*13,60)).join('')+Array.from({length:15},(_,i)=>glyph(20+i*13,84)).join('');
    for (const pattern of ['',horizontal,grid,'<path d="M25 88L205 27" stroke="black" stroke-width="3"/>',
      '<ellipse cx="120" cy="55" rx="50" ry="22"/>',line,dense]) {
      expect(await signatureAppearance(await raster(pattern))).toBe('other');
    }
  });
  it('rejects a multicolor photographic texture and a large grayscale subject on a light background', async () => {
    const width=180,height=110,raw=Buffer.alloc(width*height*3);
    for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
      const i=(y*width+x)*3;
      raw[i]=Math.round(106+55*Math.sin(x/38)+30*Math.cos(y/27));
      raw[i+1]=Math.round(128+62*Math.sin(y/23)+22*Math.cos(x/20));
      raw[i+2]=Math.round(93+50*Math.cos((x+y)/31));
    }
    const photo=await sharp(raw,{raw:{width,height,channels:3}}).jpeg().toBuffer();
    expect(await signatureAppearance(photo)).toBe('other');
    const gray='<defs><radialGradient id="g"><stop stop-color="#ddd"/><stop offset="1" stop-color="#444"/></radialGradient></defs>'+
      '<ellipse cx="104" cy="55" rx="49" ry="38" fill="url(#g)"/>';
    expect(await signatureAppearance(await raster(gray))).toBe('other');
  });
  it('declines active formats, oversize inputs, damaged raster data and cancellation', async () => {
    const huge = await sharp({create:{width:4500,height:4000,channels:3,background:'white'}}).png().toBuffer();
    for(const bytes of [huge,Buffer.alloc(8*1024*1024+1),Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      Buffer.from('%PDF-1.4'),Buffer.from('89504e470d0a1a0a001122334455','hex')])
      expect(await signatureAppearance(bytes)).toBe('unavailable');
    const sample=await raster(curves);
    expect(await signatureAppearance(sample,AbortSignal.abort())).toBe('unavailable');
    const c=new AbortController(), work=signatureAppearance(sample,c.signal); c.abort();
    expect(await work).toBe('unavailable');
  });
});
