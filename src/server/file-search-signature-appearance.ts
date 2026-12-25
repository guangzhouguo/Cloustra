import sharp from './image-codec.js';

type Appearance = 'ink_like' | 'other' | 'unavailable';
const maxBytes = 8 * 1024 * 1024;
const maxPixels = 16_000_000;

// Restrict native decoders to raster containers before handing them any bytes.
// In particular, never render a supplied SVG or a document as part of a search.
function isRaster(bytes: Buffer) {
  const header = bytes.subarray(0, 32);
  if (header.length < 12) return false;
  if (header.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) ||
      (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff)) return true;
  const tag = header.toString('latin1');
  return /^(?:GIF8[79]a|RIFF[\s\S]{4}WEBP|II\x2a\x00|MM\x00\x2a)/u.test(tag) ||
    (tag.slice(4,8) === 'ftyp' && /^(?:hei[cfmsx]|mif1|msf1|avif|avis)$/u.test(tag.slice(8,12)));
}

function componentShapes(mask: Uint8Array, width: number, height: number) {
  const seen = new Uint8Array(mask.length), queue = new Int32Array(mask.length);
  const shapes: {size: number; height: number; bottom: number}[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || seen[i]) continue;
    queue[0] = i; seen[i] = 1;
    let count = 1, minY = height, maxY = 0;
    for (let j = 0; j < count; j++) {
      const cur = queue[j], x = cur % width, y = Math.floor(cur / width);
      minY = Math.min(minY,y); maxY = Math.max(maxY,y);
      for (let yy = Math.max(0,y-1); yy <= Math.min(height-1,y+1); yy++) {
        for (let xx = Math.max(0,x-1); xx <= Math.min(width-1,x+1); xx++) {
          const next = yy*width + xx;
          if (mask[next] && !seen[next]) { seen[next] = 1; queue[count++] = next; }
        }
      }
    }
    shapes.push({size: count, height: maxY-minY+1, bottom: maxY});
  }
  return shapes;
}

function resemblesInk(rgb: Buffer, w: number, h: number) {
  const pixels = w*h, luminance = new Uint8Array(pixels), histogram = new Uint32Array(256);
  for (let i = 0; i < pixels; i++) {
    const ch = i*3;
    const y = (rgb[ch]*54 + rgb[ch+1]*183 + rgb[ch+2]*19) >> 8;
    luminance[i] = y; histogram[y]++;
  }
  // Estimate the paper from the light pixels, allowing a cream or pale gray scan.
  let paper = 255, light = histogram[paper];
  while (paper > 0 && light < pixels*0.20) light += histogram[--paper];
  if (paper < 178) return false;
  const mask = new Uint8Array(pixels), rows = new Uint16Array(h);
  let ink = 0, deep = 0, background = 0, x0 = w, y0 = h, x1 = -1, y1 = -1;
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < pixels; i++) {
    const yValue = luminance[i], ch = i*3;
    if (yValue >= paper-17 && Math.max(rgb[ch],rgb[ch+1],rgb[ch+2])-Math.min(rgb[ch],rgb[ch+1],rgb[ch+2]) < 52) background++;
    if (yValue > paper-42) continue;
    const x = i % w, y = Math.floor(i/w);
    mask[i] = 1; rows[y]++; ink++;
    if (yValue <= paper-75) deep++;
    x0=Math.min(x0,x); x1=Math.max(x1,x); y0=Math.min(y0,y); y1=Math.max(y1,y);
    sx+=x; sy+=y; sxx+=x*x; syy+=y*y; sxy+=x*y;
  }
  const boxWidth = x1-x0+1, boxHeight = y1-y0+1;
  if (background < pixels*0.68 || ink < Math.max(24,pixels*0.0015) || deep < ink*0.16 || ink > pixels*0.31 ||
      boxWidth < 12 || boxHeight < 6 || boxWidth > boxHeight*22 || boxHeight > boxWidth*3 ||
      ink > boxWidth*boxHeight*0.57) return false;
  const covariance = sxy - sx*sy/ink, vx = sxx - sx*sx/ink, vy = syy - sy*sy/ink;
  if (vx <= 0 || vy <= 0 || covariance*covariance > 0.88*vx*vy) return false;

  // Large solid areas and straight ruling are common in photos, tables, logos and blank forms.
  const ruled = new Uint8Array(pixels);
  let edges = 0, lines = 0;
  function markRun(start: number, end: number, step: number, threshold: number) {
    if (end-start < threshold*step) return;
    for (let i = start; i < end; i += step) if (!ruled[i]) { ruled[i] = 1; lines++; }
  }
  for (let y = y0; y <= y1; y++) {
    let start = x0;
    for (let x = x0; x <= x1+1; x++) {
      const i = y*w+x;
      if (x <= x1 && mask[i]) {
        if (x === 0 || x === w-1 || y === 0 || y === h-1 || !mask[i-1] || !mask[i+1] || !mask[i-w] || !mask[i+w]) edges++;
      } else { markRun(y*w+start, i, 1, Math.max(9,boxWidth*.52)); start = x+1; }
    }
  }
  for (let x = x0; x <= x1; x++) {
    let start = y0;
    for (let y = y0; y <= y1+1; y++) {
      if (y <= y1 && mask[y*w+x]) continue;
      markRun(start*w+x, y*w+x, w, Math.max(9,boxHeight*.64)); start = y+1;
    }
  }
  if (lines > ink*.56 || edges < ink*.28) return false;

  const shapes = componentShapes(mask,w,h);
  const substantial = shapes.filter(c => c.size >= Math.max(5,ink*.005));
  if (!substantial.length || substantial.length > 38 || shapes.filter(c=>c.size < 4).reduce((n,c)=>n+c.size,0) > ink*.26) return false;
  const heights = substantial.map(c=>c.height).sort((a,b)=>a-b), bottoms = substantial.map(c=>c.bottom).sort((a,b)=>a-b);
  const mid = Math.floor(heights.length/2), commonHeight = heights[mid], baseline = bottoms[mid];
  // Many similarly sized glyphs on a regular baseline are characteristic of a printed line.
  if (substantial.length >= 8 && substantial.filter(c =>
    Math.abs(c.height-commonHeight) <= Math.max(2,commonHeight*.24) &&
    Math.abs(c.bottom-baseline) <= Math.max(2,commonHeight*.20)).length >= substantial.length*.66) return false;
  let bands = 0, bandInk = 0;
  for (let y = y0; y <= y1+1; y++) {
    if (y <= y1 && rows[y]) bandInk += rows[y];
    else { if (bandInk >= ink*.06) bands++; bandInk=0; }
  }
  return bands < 3 || substantial.length < 7;
}

/** A coarse visual clue only. No thumbnails, pixel values, identities or strings leave this check. */
export async function signatureAppearance(bytes: Buffer, signal?: AbortSignal): Promise<Appearance> {
  if (signal?.aborted || !bytes.length || bytes.length > maxBytes || !isRaster(bytes)) return 'unavailable';
  const stop = signal ? AbortSignal.any([signal,AbortSignal.timeout(1200)]) : AbortSignal.timeout(1200);
  const pipeline = sharp(bytes,{limitInputPixels:maxPixels,failOn:'error',sequentialRead:true}).timeout({seconds:1});
  let aborted!: () => void;
  const cancelled = new Promise<Appearance>(resolve => {
    aborted = () => { pipeline.destroy(); resolve('unavailable'); };
    stop.addEventListener('abort', aborted, {once:true});
  });
  const process = async (): Promise<Appearance> => {
    const meta = await pipeline.metadata();
    if (stop.aborted || !meta.width || !meta.height || meta.width*meta.height > maxPixels || (meta.pages ?? 1) !== 1 ||
        !['png','jpeg','gif','webp','heif','avif','tiff'].includes(meta.format ?? '')) return 'unavailable';
    const {data,info} = await pipeline.rotate().resize({width:256,height:192,fit:'inside',withoutEnlargement:true})
      .flatten({background:'#ffffff'}).removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});
    if (stop.aborted || info.channels !== 3) return 'unavailable';
    return resemblesInk(data,info.width,info.height) ? 'ink_like' : 'other';
  };
  try { return await Promise.race([process(),cancelled]); }
  catch { return 'unavailable'; }
  finally { stop.removeEventListener('abort',aborted); }
}
