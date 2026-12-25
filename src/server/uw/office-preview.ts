import {macOfficeKit,kitInvocation} from './office-kit.js';
import {officeRoot,officeBinary} from './office-paths.js';
import { constants } from 'node:fs';
import { access, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { SaxesParser } from 'saxes';
import {inspectLegacyDocument,legacyOfficeSandbox} from './legacy-office.js';
import { fontConfig } from './preview-fonts.js';
import { secureDirectory } from '../../shared/private-files.mjs';

export type OfficeKind = 'doc' | 'docx' | 'ppt' | 'pptx' | 'xlsx';
const failure = (status:number,message:string)=>Object.assign(new Error(message),{status});
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_XML_BYTES = 8 * 1024 * 1024;
const externalContent = () => failure(415,'此 Office 文件包含外部链接或动态数据，请将内容嵌入文件、移除外部数据连接后再打开。');

/** Parse only bounded OOXML parts; never resolve an entity or fetch a linked resource. */
interface PackageBinding {
  part:string;
  declaredTypes:string[];
  documentTargets:string[];
}
function inspectXml(bytes:Buffer,filename:string,binding?:PackageBinding):void {
  let xml:string;
  if(bytes[0]===0xff&&bytes[1]===0xfe)xml=bytes.subarray(2).toString('utf16le');
  else if(bytes[0]===0xfe&&bytes[1]===0xff){const copy=Buffer.from(bytes.subarray(2));if(copy.length%2)throw failure(415,'Office XML 格式无效。');xml=copy.swap16().toString('utf16le');}
  else xml=bytes.toString('utf8');
  const parser=new SaxesParser({xmlns:true});
  let formula:string|null=null,fieldText='',field=false;
  const blockedFormula=(value:string)=>/\b(?:WEBSERVICE|RTD|DDE|IMAGE|STOCKHISTORY|CUBE\w*|SQL\.REQUEST|REGISTER\.ID|CALL|EXEC|RUN)\s*\(/i.test(value)||/\[[^\]]+\][^!]*!/.test(value)||value.includes('|');
  const blockedField=(value:string)=>/\b(?:INCLUDEPICTURE|INCLUDETEXT|DDEAUTO|DDE|DATABASE|LINK)\b/i.test(value);
  parser.on('doctype',()=>{throw failure(415,'Office XML 不支持实体声明。');});
  parser.on('error',()=>{throw failure(415,'Office XML 格式无效。');});
  parser.on('opentag',tag=>{
    const attrs=new Map(Object.values(tag.attributes).map(attribute=>[attribute.local,attribute.value]));
    if(binding&&filename==='[content_types].xml'&&tag.local==='Override'&&tag.uri==='http://schemas.openxmlformats.org/package/2006/content-types'&&attrs.get('PartName')==='/'+binding.part){
      binding.declaredTypes.push(attrs.get('ContentType')??'');
    }
    if(filename.endsWith('.rels')&&tag.local==='Relationship'){
      const type=attrs.get('Type')??'',target=attrs.get('Target')??'';
      const external=attrs.get('TargetMode')?.trim().toLowerCase()==='external'||/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target);
      const hyperlink=/^http:\/\/(?:schemas\.openxmlformats\.org\/officeDocument\/2006|purl\.oclc\.org\/ooxml\/officeDocument)\/relationships\/hyperlink$/.test(type);
      if(external&&!hyperlink)throw externalContent();
      if(binding&&filename==='_rels/.rels'&&tag.uri==='http://schemas.openxmlformats.org/package/2006/relationships'&&/^http:\/\/(?:schemas\.openxmlformats\.org\/officeDocument\/2006|purl\.oclc\.org\/ooxml\/officeDocument)\/relationships\/officeDocument$/.test(type)){
        binding.documentTargets.push(target.replace(/^(?:\.\/|\/)/,''));
      }
    }
    if(filename.startsWith('xl/')&&(tag.local==='f'||tag.local==='definedName'))formula='';
    if(filename.startsWith('word/')&&tag.local==='instrText')field=true;
    if(filename.startsWith('word/')&&tag.local==='fldSimple'&&blockedField(attrs.get('instr')??''))throw externalContent();
  });
  const text=(value:string)=>{if(formula!==null)formula+=value;if(field)fieldText+=value;};
  parser.on('text',text);parser.on('cdata',text);
  parser.on('closetag',tag=>{
    if(formula!==null&&(tag.local==='f'||tag.local==='definedName')){if(blockedFormula(formula))throw externalContent();formula=null;}
    if(tag.local==='instrText')field=false;
  });
  parser.write(xml).close();
  // A field instruction may be split across multiple Word runs.
  if(blockedField(fieldText))throw externalContent();
}

/** Bound the ZIP directory and inflate only small XML parts needed for safe preview. */
export function detectOfficeKind(bytes:Buffer,name:string,options:{requireMainPartBinding?:boolean}={}):OfficeKind|undefined {
  const extension=extname(name).slice(1).toLowerCase();
  if(extension==='doc'||extension==='ppt'){inspectLegacyDocument(bytes,extension);return extension;}
  if(extension!=='docx'&&extension!=='pptx'&&extension!=='xlsx')return undefined;
  const part=extension==='docx'?'word/document.xml':extension==='pptx'?'ppt/presentation.xml':'xl/workbook.xml';
  const binding:PackageBinding|undefined=options.requireMainPartBinding?{part,declaredTypes:[],documentTargets:[]}:undefined;
  const invalid=()=>failure(415,'此 Office 文件格式无效，请重新保存为 DOCX、PPTX 或 XLSX。');
  if(bytes.length<22||bytes.readUInt32LE(0)!==0x04034b50)throw invalid();
  let end=-1;
  for(let offset=bytes.length-22;offset>=Math.max(0,bytes.length-65557);offset--){
    if(bytes.readUInt32LE(offset)===0x06054b50&&offset+22+bytes.readUInt16LE(offset+20)===bytes.length){end=offset;break;}
  }
  if(end<0||bytes.readUInt16LE(end+4)!==0||bytes.readUInt16LE(end+6)!==0)throw invalid();
  const count=bytes.readUInt16LE(end+10),size=bytes.readUInt32LE(end+12),start=bytes.readUInt32LE(end+16);
  if(count<1||count>10000||bytes.readUInt16LE(end+8)!==count||start+size!==end)throw invalid();
  let cursor=start,total=0,xmlTotal=0;
  const names=new Set<string>();
  for(let entry=0;entry<count;entry++){
    if(cursor+46>end||bytes.readUInt32LE(cursor)!==0x02014b50)throw invalid();
    const length=bytes.readUInt16LE(cursor+28),extra=bytes.readUInt16LE(cursor+30),comment=bytes.readUInt16LE(cursor+32);
    if(cursor+46+length+extra+comment>end||(bytes.readUInt16LE(cursor+8)&1)!==0)throw invalid();
    total+=bytes.readUInt32LE(cursor+24);
    if(total>200*1024*1024)throw failure(413,'Office 文件展开后过大，请减少图片或页面。');
    const filename=bytes.subarray(cursor+46,cursor+46+length).toString('utf8').toLowerCase();
    if(filename.split('/').includes('..')||filename.startsWith('/')||filename.includes('\\')||filename.endsWith('vbaproject.bin')||names.has(filename))throw invalid();
    if(/^xl\/(?:externalLinks|macrosheets|dialogsheets)\//i.test(filename)||filename==='xl/connections.xml')throw externalContent();
    if(filename.endsWith('.rels')||filename.endsWith('.xml')){
      const expanded=bytes.readUInt32LE(cursor+24),compressed=bytes.readUInt32LE(cursor+20),method=bytes.readUInt16LE(cursor+10),local=bytes.readUInt32LE(cursor+42);
      xmlTotal+=expanded;
      if(expanded>MAX_XML_BYTES||xmlTotal>32*1024*1024)throw failure(413,'Office XML 内容过多，请拆分文件后重试。');
      if(local+30>start||bytes.readUInt32LE(local)!==0x04034b50||bytes.readUInt16LE(local+8)!==method)throw invalid();
      const nameLength=bytes.readUInt16LE(local+26),data=local+30+nameLength+bytes.readUInt16LE(local+28);
      if(data+compressed>start||bytes.subarray(local+30,local+30+nameLength).toString('utf8').toLowerCase()!==filename)throw invalid();
      const source=bytes.subarray(data,data+compressed);
      let content:Buffer;
      try{content=method===0?source:method===8?inflateRawSync(source,{maxOutputLength:MAX_XML_BYTES}):Buffer.alloc(0);}catch{throw invalid();}
      if(content.length!==expanded)throw invalid();
      inspectXml(content,filename,binding);
    }
    names.add(filename);cursor+=46+length+extra+comment;
  }
  if(cursor!==end||!names.has('[content_types].xml')||!names.has(part))throw invalid();
  if(binding){
    const kind=extension==='docx'?'wordprocessingml.document':extension==='pptx'?'presentationml.presentation':'spreadsheetml.sheet';
    const contentType='application/vnd.openxmlformats-officedocument.'+kind+'.main+xml';
    if(binding.documentTargets.length!==1||binding.documentTargets[0]!==part||binding.declaredTypes.length!==1||binding.declaredTypes[0]!==contentType)throw invalid();
  }
  return extension;
}

export async function resolveOfficeExecutable(option?:string,includeManaged=true):Promise<string>{
  const configured=option??process.env.BUTLER_SOFFICE_PATH;
  const systemPaths=(process.env.PATH??'').split(':').filter(Boolean).map(path=>join(path,'soffice'));
  const candidates=option?[option]:[
    ...(configured?[configured]:[]),
    ...(includeManaged?[officeBinary(join(officeRoot(),'office'))]:[]),
    ...(process.platform==='linux'?systemPaths:[]),
    join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/override/soffice'),
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    ...(process.platform==='win32'?[join(process.env.ProgramFiles||'C:\\Program Files','LibreOffice/program/soffice.exe'),join(process.env.LOCALAPPDATA||homedir(),'Programs/LibreOffice/program/soffice.exe')]:[]),
    ...(process.env.PATH??'').split(delimiter).filter(Boolean).map(path=>join(path,process.platform==='win32'?'soffice.exe':'soffice')),
  ];
  for(const candidate of candidates)try{await access(candidate,constants.X_OK);return candidate;}catch{}
  throw failure(503,'Office 预览组件未安装，请到本机「应用中心 → 管理应用」安装 '+(process.platform==='darwin'?'LibreOfficeKit':'LibreOffice')+' 后重试。');
}
async function suiteInvocation(option:string|undefined,kind:OfficeKind,work:string,renderInput:string,output:string){
  let command=await resolveOfficeExecutable(option);
  const windows=process.platform==='win32';
  // The console launcher waits for LibreOffice's rendering child to finish.
  if(windows&&/soffice\.exe$/i.test(command)){const consoleCommand=command.slice(0,-4)+'.com';try{await access(consoleCommand,constants.X_OK);command=consoleCommand;}catch{}}
  const profile=join(work,'profile');
  await mkdir(join(profile,'user'),{recursive:true,mode:0o700});
  // A private profile prevents both attaching to a running desktop process and executing macros.
  await writeFile(join(profile,'user/registrymodifications.xcu'),'<?xml version="1.0" encoding="UTF-8"?><oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item></oor:items>',{mode:0o600});
  const sandbox=kind==='doc'||kind==='ppt'?await legacyOfficeSandbox(command,work):{command,prefix:[]};
  const fonts=await fontConfig(work);
  const args=[...sandbox.prefix,`-env:UserInstallation=${pathToFileURL(profile).href}`,'--headless','--nologo','--nodefault','--nolockcheck','--norestore','--convert-to',`pdf:${kind==='doc'||kind==='docx'?'writer_pdf_Export':kind==='ppt'||kind==='pptx'?'impress_pdf_Export':'calc_pdf_Export'}`,'--outdir',output,renderInput];
  const supervisor=windows?fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../../../.local/windows-owned-process/native/CloustraOwnedProcess.exe':'../../native/CloustraOwnedProcess.exe',import.meta.url)):sandbox.command;
  // CloustraOwnedProcess verifies its parent and starts the renderer inside the isolated work directory.
  return {command:supervisor,args:windows?[String(process.pid),work,sandbox.command,...args]:args,env:{...process.env,...(fonts?{FONTCONFIG_FILE:fonts}:{})}};
}
export async function officePreviewReady(){
  return !!await macOfficeKit()||await resolveOfficeExecutable().then(()=>true,()=>false);
}
/** Convert in an isolated process/profile. The source is never modified. */
export async function convertOfficeToPdf(inputPath:string,outputDir:string,kind:OfficeKind,options:{timeoutMs?:number;soffice?:string;signal?:AbortSignal}={}):Promise<string>{
  const signal=options.signal;
  signal?.throwIfAborted();
  const input=resolve(inputPath),directory=resolve(outputDir);
  if(extname(input).toLowerCase()!=='.'+kind)throw failure(415,'Office 文件扩展名与格式不一致。');
  const info=await stat(input);if(!info.isFile()||info.size<1||info.size>MAX_BYTES)throw failure(413,'仅支持不超过 50 MB 的 Office 文件。');
  if(detectOfficeKind(await readFile(input),input)!==kind)throw failure(415,'Office 文件格式无效。');
  // Explicit converters are used by compatibility tools and controlled tests.
  const kit=options.soffice===undefined?await macOfficeKit():undefined;
  const windows=process.platform==='win32';
  await mkdir(directory,{recursive:true,mode:0o700});
  // LibreOffice still rejects long Windows profile/output paths silently. Only
  // Node touches the original and destination; the renderer sees a short copy.
  // Native macOS Kit needs a short, canonical scratch path inside the sandbox.
  const work=await mkdtemp(kit?'/private/tmp/cloustra-kit-':join(windows?tmpdir():directory,windows?'cloustra-office-':'.office-'));
  try{
    if(windows)secureDirectory(work);
    const output=join(work,'rendered');
    await mkdir(output,{mode:0o700});
    const renderInput=kit||windows||kind==='doc'||kind==='ppt'?join(work,'source.'+kind):input;
    if(renderInput!==input)await copyFile(input,renderInput);
    const rendered=join(output,basename(renderInput,extname(renderInput))+'.pdf');
    // Preview deadlines use performance.now(), but the native Kit CLI accepts integer milliseconds only.
    const timeoutMs=Math.max(1,Math.floor(Math.min(90000,options.timeoutMs??60000)));
    const invocation=kit?await kitInvocation(kit,work,renderInput,rendered,timeoutMs,MAX_BYTES)
      :await suiteInvocation(options.soffice,kind,work,renderInput,output);
    signal?.throwIfAborted();
    await new Promise<void>((accept,reject)=>{
      const child=spawn(invocation.command,invocation.args,{windowsHide:true,cwd:work,stdio:['ignore','pipe','pipe'],detached:!windows,env:invocation.env});
      let settled=false,logs=0,stopError:Error|undefined;
      const kill=()=>{try{if(child.pid&&process.platform!=='win32')process.kill(-child.pid,'SIGKILL');else child.kill('SIGKILL');}catch{}};
      const finish=(error?:Error)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):accept();};
      const stop=(error:Error)=>{stopError??=error;kill();};
      const abort=()=>stop(failure(503,'Office 预览已停止。'));
      signal?.addEventListener('abort',abort,{once:true});
      const timer=setTimeout(()=>stop(failure(503,'Word/PPT 预览转换超时，请稍后重试或先导出 PDF。')),timeoutMs);
      const consume=(chunk:Buffer)=>{logs+=chunk.length;if(logs>1024*1024)stop(failure(422,'Office 转换输出异常，请先导出 PDF 后打开。'));};
      child.stdout.on('data',consume);child.stderr.on('data',consume);
      child.on('error',()=>finish(failure(503,'Word/PPT 预览组件无法启动。')));
      child.on('close',code=>finish(stopError??(signal?.aborted?failure(503,'Office 预览已停止。'):code===0?undefined:failure(422,'此 Office 文件暂不能转换，请先导出 PDF 后打开。'))));
      if(signal?.aborted)abort();
    });
    const result=await stat(rendered).catch(()=>{throw failure(422,'此 Office 文件未生成预览，请先导出 PDF 后打开。');});
    if(!result.isFile()||result.size<5||result.size>MAX_BYTES)throw failure(413,'Office 预览超过 50 MB，请减少页面或图片。');
    const resultBytes=await readFile(rendered);if(!resultBytes.subarray(0,1024).includes(Buffer.from('%PDF-')))throw failure(422,'Office 预览生成失败。');
    const destination=join(directory,'original.pdf');
    await copyFile(rendered,destination);return destination;
  }finally{await rm(work,{recursive:true,force:true,maxRetries:windows?8:0,retryDelay:100});}
}
