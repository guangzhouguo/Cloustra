import {fileURLToPath} from 'node:url';
import {getDocument,OPS,AnnotationMode,PermissionFlag} from 'pdfjs-dist/legacy/build/pdf.mjs';
import type {PDFDocumentProxy,PDFPageProxy,TextItem,TextStyle} from 'pdfjs-dist/types/src/display/api.js';
import type {PdfMatch,PdfScan,PdfScanRequest} from './file-search-pdf.js';

const maxChars=8192;
const heading=/^[ \t]*(?:(?:\d+(?:\.\d+)*|[IVX]+)\.?[ \t]+)?(?:references(?: and notes| cited)?|bibliography|works cited|literature cited|参考文献)[ \t]*[:：]?[ \t]*$/imu;
const key=(s:string)=>s.normalize('NFKC').replace(/\s/gu,'');
const textOp=(op:number)=>op===OPS.showText || op===OPS.showSpacedText || op===OPS.nextLineShowText || op===OPS.nextLineSetSpacingShowText;
type Box={x:number;y:number;height:number;width:number;ux:number;uy:number;vx:number;vy:number;op:number};
type PdfCanvas={canvas:HTMLCanvasElement;context:CanvasRenderingContext2D};
type Factory={create(w:number,h:number):PdfCanvas;destroy(pair:PdfCanvas):void};
type Glyph={unicode?:string;width?:number};
const geometry=(box:Box,along:number,up:number)=>[box.x+along*box.ux+up*box.vx,box.y+along*box.uy+up*box.vy];

async function pageText(page:PDFPageProxy) {
  const reader=page.streamTextContent({disableNormalization:true}).getReader();
  const items:TextItem[]=[],styles:Record<string,TextStyle>={};
  let length=0,limited=false;
  try{
    while(length<=maxChars && items.length<=4096){
      const {value,done}=await reader.read();
      if(done) break;
      Object.assign(styles,value.styles);
      for(const item of value.items){
        if(!('str' in item)) continue;
        items.push(item);
        length+=item.str.length+Number(item.hasEOL);
        if(length>maxChars || items.length>4096){limited=true;break;}
      }
    }
    if(limited) await reader.cancel();
  }finally{reader.releaseLock();}
  let text='';
  for(const item of items) text+=(item.str+(item.hasEOL?'\n':'')).slice(0,maxChars-text.length);
  return {items,styles,text,limited};
}

async function glyphBoxes(page:PDFPageProxy,items:TextItem[],styles:Record<string,TextStyle>) {
  const list=await page.getOperatorList({intent:'display',annotationMode:AnnotationMode.DISABLE});
  if(list.fnArray.length>150000) return [];
  let run=0,source='';
  const glyphs:{op:number;weight:number}[]=[];
  for(let i=0;i<list.fnArray.length && source.length<64000;i++){
    if(!textOp(list.fnArray[i])) continue;
    const args=list.argsArray[i];
    const shown=args?.at(-1);
    if(Array.isArray(shown)) for(const glyph of shown as (number|Glyph)[]){
      if(typeof glyph!=='object' || typeof glyph.unicode!=='string') continue;
      const value=key(glyph.unicode);
      for(let j=0;j<value.length;j++) glyphs.push({op:run,weight:Math.abs(glyph.width??500)/value.length || 1});
      source+=value;
      if(source.length>=64000) break;
    }
    run++;
  }
  const boxes:(Box|undefined)[]=[];
  let cursor=0;
  for(const item of items){
    if(boxes.length>=maxChars) break;
    const {str,transform}=item,needle=key(str);
    let at=needle?source.indexOf(needle,cursor):-1;
    const weights:{char:string;weight:number;op:number}[]=[];
    let total=0;
    for(const char of str){
      const folded=key(char);
      let weight=folded?0:250,op=-1;
      if(at>=0 && folded){
        op=glyphs[at]?.op??-1;
        for(let i=0;i<folded.length;i++) weight+=glyphs[at++]?.weight??1;
      }
      weights.push({char,weight:weight||500,op});total+=weight||500;
    }
    if(at>=0) cursor=at;
    const [a,b,c,d,x,y]=transform,along=Math.hypot(a,b),up=Math.hypot(c,d);
    const style=styles[item.fontName];
    // Some standard fonts (notably Symbol) have no vertical font metrics.
    // Their nominal em box still has to pass the rendered-pixel test.
    const ascent=Number.isFinite(style?.ascent)?Math.min(1.3,Math.max(.55,style.ascent)):.85;
    const descent=Number.isFinite(style?.descent)?Math.max(-.45,Math.min(0,style.descent)):-.2;
    let advance=0;
    for(const {char,weight,op} of weights){
      const width=item.width*weight/total;
      const box=op>=0 && item.dir==='ltr' && along>0 && up>0 && width>0?{
        x:x+advance*a/along+descent*c,y:y+advance*b/along+descent*d,
        height:(ascent-descent)*up,width,ux:a/along,uy:b/along,vx:c/up,vy:d/up,op,
      }:undefined;
      for(let j=0;j<char.length && boxes.length<maxChars;j++) boxes.push(box);
      advance+=width;
    }
    if(item.hasEOL) boxes.push(undefined);
  }
  return boxes;
}

function adjacent(text:string,boxes:(Box|undefined)[],start:number,end:number,view:number[],scientific:boolean,wrap:boolean) {
  let previous:Box|undefined,previousChar='',newline=false,wrapped=false;
  let firstOnLine=text.lastIndexOf('\n',start-1)+1;
  while(firstOnLine<start && /\s/u.test(text[firstOnLine])) firstOnLine++;
  const lineStart=boxes[firstOnLine]??boxes[start];
  for(let i=start;i<end;){
    const char=String.fromCodePoint(text.codePointAt(i)!),box=boxes[i];i+=char.length;
    if(/\s/u.test(char)){newline ||= /[\r\n]/u.test(char);continue;}
    if(!box) return false;
    for(const u of [0,box.width]) for(const v of [0,box.height]){
      const [x,y]=geometry(box,u,v);
      if(x<view[0]-1 || x>view[2]+1 || y<view[1]-1 || y>view[3]+1) return false;
    }
    if(previous){
      const em=Math.max(previous.height,box.height);
      if(previous.ux*box.ux+previous.uy*box.uy<.97) return false;
      const dx=box.x-previous.x,dy=box.y-previous.y;
      const gap=dx*previous.ux+dy*previous.uy-previous.width;
      const shift=dx*previous.vx+dy*previous.vy+(box.height-previous.height)/2;
      if(newline){
        if(!wrap || wrapped || !lineStart || -shift<em*.58 || -shift>em*1.95 ||
          Math.abs((box.x-lineStart.x)*box.ux+(box.y-lineStart.y)*box.uy)>2*em || gap>0) return false;
        wrapped=true;
      }else{
        if(gap<-.45*em || gap>1.15*em) return false;
        const prime=scientific && /['′ʹ]/u.test(char) && /\p{Script=Greek}/u.test(previousChar.normalize('NFKC'));
        if(Math.abs(shift)>(prime?.95:.5)*em) return false;
      }
    }
    previous=box;previousChar=char;newline=false;
  }
  return !!previous;
}

// Suppress only paint calls for selected text operators during a second rendering.
// PDF.js still advances its text matrix and processes clipping, other text, and
// later graphics. Comparing final pixels rejects invisible OCR and covered text.
function rasterProof(document:PDFDocumentProxy,page:PDFPageProxy) {
  const base=page.getViewport({scale:1});
  const viewport=page.getViewport({scale:Math.min(3,1100/Math.max(base.width,base.height))});
  const width=Math.ceil(viewport.width),height=Math.ceil(viewport.height);
  const factory=document.canvasFactory as Factory;
  let normal:Uint8ClampedArray|undefined,previousKey='',control:Uint8ClampedArray|undefined,draws=0;
  async function render(omit?:Set<number>){
    if(!(width>0 && height>0 && width*height<=1_220_000)) return;
    const pair=factory.create(width,height);
    let muted=false,ordinal=-1;
    // Each fresh context belongs only to this isolated render.
    if(omit){
      const ctx=pair.context as unknown as Record<string,(...args:unknown[])=>unknown>;
      for(const name of ['fill','stroke','fillText','strokeText','drawImage','fillRect','strokeRect']){
        const original=ctx[name];
        ctx[name]=(...args:unknown[])=>{if(!muted) return Reflect.apply(original,ctx,args);};
      }
    }
    try{
      await page.render({canvas:pair.canvas,canvasContext:pair.context,viewport,annotationMode:AnnotationMode.DISABLE,
        ...(omit && {operationsFilter:(i,ops)=>{muted=textOp(ops.fnArray[i]) && omit.has(++ordinal);return true;}}),
      }).promise;
      return pair.context.getImageData(0,0,width,height).data;
    }finally{factory.destroy(pair);}
  }
  return async(text:string,boxes:(Box|undefined)[],start:number,end:number)=>{
    const groups=[...text.slice(start,end).matchAll(/[\p{L}\p{M}\p{N}]+|[^\s]/gu)];
    const omit=new Set<number>();
    for(const group of groups) for(let i=start+group.index;i<start+group.index+group[0].length;i++){
      const box=boxes[i];if(!box) return false;
      omit.add(box.op);
    }
    const id=[...omit].sort((a,b)=>a-b).join(',');
    if(!normal) normal=await render();
    if(previousKey!==id){
      if(draws++>=8) return false;
      previousKey=id;control=await render(omit);
    }
    if(!normal || !control) return false;
    for(const word of groups){
      const from=start+word.index,to=from+word[0].length,part=boxes.slice(from,to).filter((box):box is Box=>!!box);
      const corners=part.flatMap(box=>[geometry(box,0,0),geometry(box,box.width,0),geometry(box,0,box.height),geometry(box,box.width,box.height)])
        .map(([x,y])=>viewport.convertToViewportPoint(x,y));
      const xs=corners.map(p=>p[0]),ys=corners.map(p=>p[1]);
      const left=Math.max(0,Math.floor(Math.min(...xs))),right=Math.min(width,Math.ceil(Math.max(...xs)));
      const top=Math.max(0,Math.floor(Math.min(...ys))),bottom=Math.min(height,Math.ceil(Math.max(...ys)));
      let changed=0;
      for(let y=top;y<bottom && changed<2;y++) for(let x=left;x<right;x++){
        const offset=(y*width+x)*4;
        if(Math.max(...[0,1,2].map(c=>Math.abs(normal![offset+c]-control![offset+c])))>26 && ++changed>=2) break;
      }
      if(changed<2) return false;
    }
    return true;
  };
}

async function scan({data,specs,startPage,pageLimit}:PdfScanRequest):Promise<PdfScan|undefined>{
  const library=import.meta.resolve('pdfjs-dist/build/pdf.mjs');
  const task=getDocument({data:Uint8Array.from(data),verbosity:0,disableFontFace:true,useSystemFonts:false,useWorkerFetch:false,
    useWasm:false,enableXfa:false,stopAtErrors:true,maxImageSize:6_000_000,canvasMaxAreaInBytes:12_000_000,
    cMapUrl:fileURLToPath(new URL('../cmaps/',library)),cMapPacked:true,standardFontDataUrl:fileURLToPath(new URL('../standard_fonts/',library))});
  try{
    const doc=await task.promise;
    const [permission,metadata]=await Promise.all([doc.getPermissions(),doc.getMetadata()]);
    if(permission && !permission.has(PermissionFlag.COPY) || (metadata.info as {EncryptFilterName?:string}).EncryptFilterName) return;
    const lastPage=Math.min(doc.numPages,startPage+pageLimit-1);
    if(startPage>lastPage) return;
    const probes=specs.map(spec=>new RegExp(spec.pattern,'giu'));
    const focused=specs.some(spec=>spec.focused);
    let readable=0,limited=false,referenceSection=false,best:PdfMatch|undefined,bestProbe=probes.length;
    const result=(checkedThrough:number):PdfScan=>({checkedThrough,totalPages:doc.numPages,referenceSection,
      ...(best && {match:best}),...(focused && {textCoverage:!readable?'no_text':limited?'limited_text':'bounded_text'})});
    for(let number=startPage;number<=lastPage;number++){
      const page=await doc.getPage(number);
      try{
        const content=await pageText(page);
        let text=content.text;
        if(!text.trim()){limited=true;continue;}
        readable++;limited ||= content.limited;
        if(focused){
          const ref=heading.exec(text);
          if(ref){text=text.slice(0,ref.index);referenceSection=true;}
        }
        let boxes:(Box|undefined)[]|undefined;
        const ink=rasterProof(doc,page);
        for(let i=0;i<bestProbe;i++){
          const probe=probes[i];probe.lastIndex=0;
          for(let attempt=0,hit;attempt<8 && (hit=probe.exec(text));attempt++){
            const start=hit.index,end=start+hit[0].length;
            if(!hit[0] || hit[0].length>180 || /[a-z\d]/iu.test(hit[0][0]) && /[a-z\d]/iu.test(text[start-1]??'') ||
              /[a-z\d]/iu.test(hit[0].at(-1)!) && /[a-z\d]/iu.test(text[end]??'')) continue;
            if(focused){
              if(end-start>128 || content.limited && end===text.length) continue;
              const before=text.slice(text.lastIndexOf('\n',start-1)+1,start);
              const after=text.slice(end,end+100).split(/[.!?。！？\r\n]/u)[0];
              if(/^[ \t]*\[\d+(?:[-,]\d+)*\]/u.test(before) ||
                /(?:\bsee|\bcf\.|参见|见文献)[^.!?。！？]{0,90}\[\d+[\d,; –—-]*\][^.!?。！？]*$/iu.test(before) ||
                /^[,:，： \t]*(?:see|cf\.|参见|见文献)[^.!?。！？]{0,64}\[\d+[\d,; –—-]*\]/iu.test(after)) continue;
            }
            boxes??=await glyphBoxes(page,content.items,content.styles);
            if(!adjacent(text,boxes,start,end,page.view,specs[i].prime,focused) || !await ink(text,boxes,start,end)) continue;
            const before=text.slice(Math.max(0,start-40),start).split(/[\n\r]/u).at(-1)!;
            const after=text.slice(end,end+64).split(/[\r\n]/u)[0];
            const left=start-before.length,right=end+after.length;
            const excerpt=right-left<=240 && adjacent(text,boxes,left,right,page.view,specs[i].prime,false) && await ink(text,boxes,left,right)
              ? text.slice(left,right).trim():hit[0];
            best={term:specs[i].term,page:number,phrase:hit[0],snippet:excerpt};
            bestProbe=i;
            if(i===0) return result(number);
            break;
          }
        }
        if(referenceSection) return result(number);
      }finally{page.cleanup();}
    }
    return result(lastPage);
  }finally{await task.destroy();}
}

if(process.send) process.on('message',(request:PdfScanRequest)=>{
  void scan(request).then(value=>process.send?.(value??null),()=>process.send?.(null));
});
process.once('disconnect',()=>process.exit());
