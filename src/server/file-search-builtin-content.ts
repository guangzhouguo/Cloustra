import {constants,type Stats} from 'node:fs';
import {lstat,open} from 'node:fs/promises';
import {extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {unzipSync} from 'fflate';
import {SaxesParser} from 'saxes';
import {decodeText} from './uw/text-content.js';
import {detectOfficeKind} from './uw/office-preview.js';

const textExtensions=new Set(['.txt','.md','.markdown','.csv','.tsv','.json','.log','.yaml','.yml','.srt','.tex','.bib']);
const office=new Set(['.docx','.pptx','.xlsx']);
const types:Record<string,string[]>={
  '.pdf':['com.adobe.pdf','public.composite-content'],'.doc':['com.microsoft.word.doc','public.composite-content'],
  '.docx':['org.openxmlformats.wordprocessingml.document','public.composite-content'],
  '.xlsx':['org.openxmlformats.spreadsheetml.sheet','public.spreadsheet'],'.xls':['com.microsoft.excel.xls','public.spreadsheet'],
  '.pptx':['org.openxmlformats.presentationml.presentation','public.presentation'],'.ppt':['com.microsoft.powerpoint.ppt','public.presentation'],
  '.odt':['org.oasis-open.opendocument.text','public.composite-content'],'.ods':['org.oasis-open.opendocument.spreadsheet','public.spreadsheet'],
  '.odp':['org.oasis-open.opendocument.presentation','public.presentation'],'.rtf':['public.rtf','public.composite-content','public.text'],
  '.epub':['org.idpf.epub-container','public.composite-content'],'.pages':['com.apple.iwork.pages.pages','public.composite-content'],
  '.numbers':['com.apple.iwork.numbers.numbers','public.spreadsheet'],'.key':['com.apple.iwork.keynote.key','public.presentation'],
  '.png':['public.png','public.image'],'.jpg':['public.jpeg','public.image'],'.jpeg':['public.jpeg','public.image'],
  '.gif':['com.compuserve.gif','public.image'],'.tif':['public.tiff','public.image'],'.tiff':['public.tiff','public.image'],
  '.webp':['org.webmproject.webp','public.image'],'.heic':['public.heic','public.image'],'.heif':['public.heif','public.image'],
  '.avif':['public.avif','public.image'],'.bmp':['com.microsoft.bmp','public.image'],'.svg':['public.svg-image','public.image'],
  '.mp3':['public.mp3','public.audio'],'.wav':['com.microsoft.waveform-audio','public.audio'],'.m4a':['public.mpeg-4-audio','public.audio'],
  '.mp4':['public.mpeg-4','public.movie'],'.mov':['com.apple.quicktime-movie','public.movie'],
};
const extension=(path:string)=>extname(path).toLowerCase();
const script=/^\.(?:sh|bash|zsh|fish|js|mjs|cjs|command|py|rb|pl|scpt|ps1|bat|cmd)$/u;
export function builtinFileTypes(path:string,directory:boolean) {
  const ext=extension(path);
  if (directory) return /\.(?:app|bundle|framework|plugin|kext|appex|xpc)$/iu.test(path)
    ? ['com.apple.application-bundle','com.apple.bundle','public.directory','public.item']
    : ['public.folder','public.directory','public.item'];
  const entries=types[ext] ?? (textExtensions.has(ext)?['public.plain-text','public.text']:
    script.test(ext)?['public.script']:ext==='.alias'?['com.apple.alias-file']:ext==='.webloc'?['com.apple.web-internet-location']:[]);
  return [...entries,'public.data','public.item'];
}
export const canReadBuiltinContent=(path:string)=>textExtensions.has(extension(path)) || office.has(extension(path)) || extension(path)==='.pdf';
const binaryLimit=8*1024*1024;
const textLimit=192*1024;
const sameVersion=(a:Stats,b:Stats)=>a.isFile() && b.isFile() && a.dev===b.dev && a.ino===b.ino && a.nlink===1 && b.nlink===1 &&
  a.size===b.size && a.ctimeMs===b.ctimeMs && a.mtimeMs===b.mtimeMs;
async function readVersion(path:string,expected:Stats,limit:number,signal:AbortSignal) {
  signal.throwIfAborted();
  if (!expected.isFile() || expected.nlink!==1) throw Error('无法核实普通文件。');
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    if(!sameVersion(expected,await file.stat())) throw Error('文件版本已变化。');
    const bytes=Buffer.alloc(Math.min(expected.size,limit));
    let used=0;
    while(used<bytes.length){
      signal.throwIfAborted();
      const {bytesRead}=await file.read(bytes,used,Math.min(bytes.length-used,65536),used);
      if(!bytesRead) throw Error('文件读取中断。');
      used+=bytesRead;
    }
    if(!sameVersion(expected,await file.stat()) || !sameVersion(expected,await lstat(path))) throw Error('文件版本已变化。');
    signal.throwIfAborted();
    return bytes;
  }finally{await file.close();}
}

function checkedTypes(path:string,head:Buffer) {
  const ext=extension(path),value=head.toString('latin1'),hex=head.subarray(0,8).toString('hex');
  const prefix=(p:string)=>value.startsWith(p);
  if(prefix('#!')) return ['public.script','public.data','public.item'];
  if(/^(?:7f454c46|4d5a|cffaedfe|feedfacf|cefaedfe|feedface|cafebabe|bebafeca|cafebabf|bfbafeca)/u.test(hex)) return ['public.executable','public.data','public.item'];
  const zip=prefix('PK\x03\x04'),ftyp=value.slice(4,8)==='ftyp';
  let valid=true;
  if(ext==='.pdf') valid=/%PDF-[12]\.\d/u.test(value.slice(0,1024));
  else if(office.has(ext) || ['.odt','.ods','.odp','.epub','.key','.numbers','.pages'].includes(ext)) valid=zip;
  else if(['.doc','.xls','.ppt'].includes(ext)) valid=hex==='d0cf11e0a1b11ae1';
  else if(ext==='.rtf') valid=prefix('{\\rtf');
  else if(ext==='.png') valid=hex==='89504e470d0a1a0a';
  else if(ext==='.jpg'||ext==='.jpeg') valid=hex.startsWith('ffd8ff');
  else if(ext==='.gif') valid=/^GIF8[79]a/u.test(value);
  else if(ext==='.webp'||ext==='.wav') valid=prefix('RIFF') && value.slice(8,12)===(ext==='.wav'?'WAVE':'WEBP');
  else if(ext==='.tiff'||ext==='.tif') valid=/^(?:49492a00|4d4d002a|49492b00|4d4d002b)/u.test(hex);
  else if(ext==='.bmp') valid=prefix('BM');
  else if(['.heic','.heif','.avif'].includes(ext)) valid=ftyp && /(?:hei[cfmsx]|mif1|msf1|avif|avis)/u.test(value.slice(8,128));
  else if(ext==='.mp4'||ext==='.m4a'||ext==='.mov') valid=ftyp || (ext==='.mov' && ['moov','mdat','wide'].includes(value.slice(4,8)));
  else if(ext==='.mp3') valid=prefix('ID3')||head[0]===255 && (head[1]&224)===224;
  else if(ext==='.svg') valid=/<svg(?:\s|>)/u.test(value);
  else if(textExtensions.has(ext)) valid=!head.includes(0) || hex.startsWith('fffe') || hex.startsWith('feff');
  return valid?builtinFileTypes(path,false):[];
}
export async function verifiedBuiltinFileTypes(path:string,stat:Stats,signal:AbortSignal):Promise<string[]> {
  signal.throwIfAborted();
  try{
    if(stat.isDirectory()) {
      const current=await lstat(path);
      signal.throwIfAborted();
      return current.isDirectory() && current.dev===stat.dev && current.ino===stat.ino?builtinFileTypes(path,true):[];
    }
    return checkedTypes(path,await readVersion(path,stat,1024,signal));
  }
  catch{signal.throwIfAborted();return [];}
}

interface Content {text:string; title:string; authors:string[]; limited:boolean}
const empty=(limited:boolean):Content=>({text:'',title:'',authors:[],limited});

function plainContent(bytes:Buffer,path:string,partial:boolean):Content {
  let text:string|undefined;
  // Truncation may bisect a UTF-8 scalar or the final UTF-16 surrogate pair.
  for(let cut=0;cut<=(partial?3:0);cut++) {
    try{text=decodeText(bytes.subarray(0,bytes.length-cut)).text;break;}catch{/* Try the preceding character boundary. */}
  }
  if(text===undefined) return empty(true);
  const title=/^\.m(?:d|arkdown)$/u.test(extension(path))?text.match(/^#\s+(.+)$/mu)?.[1]?.trim():'';
  return {text,title:title?.slice(0,1000)??'',authors:[],limited:partial};
}

async function pdfContent(bytes:Buffer,signal:AbortSignal,metadataOnly:boolean):Promise<Content>{
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  signal.throwIfAborted();
  const library=import.meta.resolve('pdfjs-dist/build/pdf.mjs');
  const task=getDocument({data:Uint8Array.from(bytes),verbosity:0,disableFontFace:true,useSystemFonts:false,useWorkerFetch:false,useWasm:false,
    enableXfa:false,stopAtErrors:true,cMapUrl:fileURLToPath(new URL('../cmaps/',library)),cMapPacked:true,
    standardFontDataUrl:fileURLToPath(new URL('../standard_fonts/',library))});
  const stop=()=>{void task.destroy().catch(()=>{});};
  signal.addEventListener('abort',stop,{once:true});
  const result=empty(false);
  try{
    const doc=await task.promise;
    try {
      const meta=await doc.getMetadata();
      const info=meta.info as {Title?:unknown;Author?:unknown};
      const ttl=info.Title || meta.metadata?.get('dc:title'), by=info.Author || meta.metadata?.get('dc:creator');
      if(typeof ttl==='string') result.title=ttl.slice(0,1000);
      result.authors=(Array.isArray(by)?by:[by]).filter((item):item is string=>typeof item==='string').slice(0,24).map(value=>value.slice(0,500));
    }catch{result.limited=true;}
    if(metadataOnly) return result;
    result.limited ||= doc.numPages>16;
    for(let i=1;i<=Math.min(16,doc.numPages);i++){
      signal.throwIfAborted();
      if(result.text.length>=textLimit){result.limited=true;break;}
      const page=await doc.getPage(i), chunks=page.streamTextContent().getReader();
      let pageHasText=false;
      try{
        for(;;){
          signal.throwIfAborted();
          const {done,value}=await chunks.read();if(done) break;
          for(const part of value.items){
            if(typeof part.str!=='string') continue;
            if(part.str.trim()) pageHasText=true;
            const text=part.str+(part.hasEOL?'\n':' ');
            const room=textLimit-result.text.length;
            result.text+=text.slice(0,room);
            if(text.length>=room){result.limited=true;break;}
          }
          if(result.text.length>=textLimit){await chunks.cancel();break;}
        }
      }finally{chunks.releaseLock();page.cleanup();}
      if(!pageHasText) result.limited=true;
      if(result.text.length<textLimit) result.text+='\n';
    }
  }catch{signal.throwIfAborted();result.limited=true;}
  finally{signal.removeEventListener('abort',stop);await task.destroy().catch(()=>{});}
  return result;
}

const wordNS='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const drawingNS='http://schemas.openxmlformats.org/drawingml/2006/main';
const sheetNS='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const dc='http://purl.org/dc/elements/1.1/';
function officeContent(bytes:Buffer,path:string,signal:AbortSignal,metadataOnly:boolean):Content {
  const kind=detectOfficeKind(bytes,path,{requireMainPartBinding:true});
  if(!kind || kind==='doc') return empty(true);
  const result=empty(false);
  let expanded=0;
  const parts=unzipSync(bytes,{filter(part){
    const selected=part.name==='docProps/core.xml' || !metadataOnly && (kind==='docx'?part.name==='word/document.xml':
      kind==='pptx'?/^ppt\/slides\/slide\d+\.xml$/u.test(part.name):
      part.name==='xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/u.test(part.name));
    if(!selected){
      if(!metadataOnly && /^(?:word\/(?:header|footer|footnotes|endnotes)|ppt\/notesSlides\/notesSlide|(?:word|ppt|xl)\/media\/)/u.test(part.name)) result.limited=true;
      return false;
    }
    if(part.originalSize>2*1024*1024 || expanded+part.originalSize>4*1024*1024){result.limited=true;return false;}
    expanded+=part.originalSize;
    return true;
  }});
  const parse=(key:string,configure:(parser:SaxesParser<{xmlns:true}>)=>void)=>{
    signal.throwIfAborted();
    const parser=new SaxesParser({xmlns:true});
    parser.on('doctype',()=>{throw Error('不支持文稿 XML 实体。');});
    configure(parser);
    parser.write(new TextDecoder('utf-8',{fatal:true}).decode(parts[key])).close();
  };
  if(parts['docProps/core.xml']) parse('docProps/core.xml',parser=>{
    let field='',value='';
    parser.on('opentag',tag=>{if(tag.uri===dc && (tag.local==='title'||tag.local==='creator')){field=tag.local;value='';}});
    parser.on('text',text=>{if(field) value=(value+text).slice(0,1000);});
    parser.on('closetag',tag=>{
      if(tag.uri!==dc||tag.local!==field) return;
      if(field==='title') result.title=value.trim();
      else if(value.trim() && result.authors.length<24) result.authors.push(value.trim());
      field='';
    });
  });
  if(metadataOnly) return result;
  const append=(text:string)=>{
    const room=textLimit-result.text.length;
    if(text.length>room) result.limited=true;
    result.text+=text.slice(0,room);
  };
  const shared:string[]=[];
  const keys=Object.keys(parts).filter(key=>key!=='docProps/core.xml').sort((a,b)=>
    Number(b==='xl/sharedStrings.xml')-Number(a==='xl/sharedStrings.xml') || a.localeCompare(b,'en',{numeric:true}));
  for(const key of keys){
    if(result.text.length>=textLimit){result.limited=true;break;}
    parse(key,parser=>{
      let hidden=0,capture=false,isSharedCell=false,value='',stringEntry='';
      const sharedPart=key==='xl/sharedStrings.xml';
      parser.on('opentag',tag=>{
        if(hidden){hidden++;return;}
        if(tag.uri===wordNS && ['del','moveFrom','txbxContent'].includes(tag.local)){hidden=1;return;}
        if(tag.uri===wordNS && tag.local==='t' || tag.uri===drawingNS && tag.local==='t' ||
            tag.uri===sheetNS && (tag.local==='t'||tag.local==='v')) {capture=true;value='';}
        if(tag.uri===sheetNS && tag.local==='si') stringEntry='';
        if(tag.uri===sheetNS && tag.local==='c') isSharedCell=tag.attributes.t?.value==='s';
      });
      parser.on('text',text=>{if(capture && !hidden) value+=text;});
      parser.on('closetag',tag=>{
        if(hidden){hidden--;return;}
        if(capture && (tag.local==='t'||tag.local==='v')){
          capture=false;
          if(sharedPart) stringEntry+=value;
          else if(isSharedCell && tag.local==='v') append(shared[Number(value)]??'');
          else append(value);
        }
        if(sharedPart && tag.local==='si') shared.push(stringEntry);
        if(!sharedPart && ((tag.uri===wordNS||tag.uri===drawingNS) && ['p','br','tab'].includes(tag.local) ||
            tag.uri===sheetNS && ['c','row'].includes(tag.local))) append('\n');
        if(tag.uri===sheetNS && tag.local==='c') isSharedCell=false;
      });
    });
  }
  if(!result.text.trim()) result.limited=true;
  return result;
}

export async function readBuiltinFileContent(path:string,stat:Stats,signal:AbortSignal,metadataOnly=false):Promise<Content> {
  signal.throwIfAborted();
  if(!stat.isFile() || stat.nlink!==1 || stat.mode&0o111 || !canReadBuiltinContent(path)) return empty(true);
  const plain=textExtensions.has(extension(path));
  if(metadataOnly && plain && !/^\.m(?:d|arkdown)$/u.test(extension(path))) return empty(false);
  if(!plain && stat.size>binaryLimit) return empty(true);
  try{
    const bytes=await readVersion(path,stat,plain?textLimit:binaryLimit,signal);
    const actual=checkedTypes(path,bytes.subarray(0,1024));
    if(!actual.length || actual.some(t=>t==='public.executable'||t==='public.script')) return empty(true);
    if(plain) {
      const result=plainContent(bytes,path,stat.size>bytes.length);
      return metadataOnly ? {...result,text:''} : result;
    }
    if(extension(path)==='.pdf') return await pdfContent(bytes,AbortSignal.any([signal,AbortSignal.timeout(4000)]),metadataOnly);
    return officeContent(bytes,path,signal,metadataOnly);
  }catch{signal.throwIfAborted();return empty(true);}
}
