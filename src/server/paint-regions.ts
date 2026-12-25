import {documentWorker, observeWorker, type RuntimeObserver} from './document-runtime.js';
import {domainBuilder,domainRouter,remoteBytes,remotePath,json} from './remote/domain.js';
import {PAINT_CONTRACTS} from '../shared/remote/paint.js';
import {paintOverviewDimensions,type PaintOverviewScale} from '../shared/paint.js';
import {z} from 'zod';
import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {access,lstat,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import sharp from './image-codec.js';
import {checkedPaintPath,readComputerPaintFile} from './paint-files.js';
import {replacePaintOriginal,withPaintOriginalLock,writePaintJournal} from './paint-original-sync.js';
import {restorePaintRegion} from './paint-precision.js';
import type {UwDocuments} from './uw/documents.js';
import type {PaintSpace} from './paint-space.js';
import {isRegionFilename,type PaintSource,type PaintRect,type PaintComposite,type PaintFormat} from '../shared/paint.js';
const fail=(status:number,message:string)=>Object.assign(Error(message),{status});
const uuid=z.string().uuid(),digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
import {sourceSchema,rectSchema,sourceQuery,requestSchema} from '../shared/remote/paint.js';
const image=(bytes:Buffer)=>sharp(bytes,{limitInputPixels:100000000}).rotate();
interface Manifest {source:PaintSource;revision:string;rect:PaintRect;name:string;width:number;height:number;syncOriginal?:boolean;syncPath?:string;scale?:number}
interface Commit {beforeRevision:string;afterRevision:string;response:PaintComposite;pixelsRevision?:string;complete?:boolean}
export function createPaintRegionHandlers(options:{dataDir:string;projectRoot:string;home?:string;onRuntime?:RuntimeObserver;documents?:UwDocuments;paintSpace?:PaintSpace}){
 const exec=(python:string,args:string[],opts:{encoding:'buffer';timeout:number;maxBuffer:number})=>{
  const job=promisify(execFile)(python,args,opts);
  observeWorker(job.child,'layeredImages',options.onRuntime);
  return job;
 };
 const {handlers,register}=domainBuilder(PAINT_CONTRACTS),home=options.home??homedir(),directory=join(options.dataDir,'paint-regions');
 const locks=new Map<string,Promise<PaintComposite>>();
 async function writablePath(path:string):Promise<string|undefined>{
  const local=relative(resolve(options.dataDir),path);
  if(local===''||!isAbsolute(local)&&local!=='..'&&!local.startsWith('..'+sep))return;
  try{
   const {target}=await checkedPaintPath(home,path),info=await lstat(target);
   if(!info.isFile()||info.nlink!==1)return;
   await access(target,constants.W_OK);await access(dirname(target),constants.W_OK);return resolve(target);
  }catch{return;}
 }
 async function read(source:PaintSource,live=false){
  let file:{name:string;bytes:Buffer};
  let syncPath:string|undefined,syncHome=home,syncsOriginal=false;
  if('path'in source){file=await readComputerPaintFile(home,source.path,200*1024*1024);syncPath=await writablePath(source.path);}
  else if('paintId'in source){
   if(!options.paintSpace)throw fail(503,'PS 作品空间暂不可用。');
   const saved=await options.paintSpace.read(source.paintId);file=saved;syncPath=saved.writable?saved.path:undefined;syncHome=saved.boundaryHome;syncsOriginal=saved.entry.syncsOriginal;
  }
  else{
   if(!options.documents)throw fail(503,'M 空间暂不可用。');
   const doc=await options.documents.get(source.threadId,source.documentId,source.revision);
   if(doc.kind!=='image')throw fail(415,'局部高清目前支持 PNG、JPG、WebP 图片。');
   const original=live?await options.documents.paintOriginalPath(source.threadId,source.documentId,source.revision):null;
   syncPath=original?await writablePath(original):undefined;
   file=syncPath?await readComputerPaintFile(home,syncPath,200*1024*1024):await options.documents.download(source.threadId,source.documentId,source.revision);
  }
  if(!isRegionFilename(file.name))throw fail(415,'局部高清目前支持 PNG、JPG、WebP；PSD 请完整打开。');
  const meta=await sharp(file.bytes,{limitInputPixels:100000000}).metadata();
  if(!meta.width||!meta.height||!['png','jpeg','webp'].includes(meta.format??'')||(meta.pages??1)>1)throw fail(415,'此图片暂不能局部编辑。');
  const swap=(meta.orientation??1)>=5;
  // The editor exports 8-bit RGBA; preserve higher-depth originals as copies.
  if(meta.depth!=='uchar'){
   // A fallback must keep reading the same immutable M revision at compose.
   if(syncPath&&'threadId'in source)return read(source,false);
   syncPath=undefined;
  }
  const format=meta.format as PaintFormat,note=meta.depth!=='uchar'?'原图色深超过当前画布的 8 位精度，将保存副本并保留原图。':format==='jpeg'?'JPEG 为有损格式，保存采用最高质量；重新编码可能轻微改变选区外像素。':undefined;
  return {...file,revision:digest(file.bytes),width:swap?meta.height:meta.width,height:swap?meta.width:meta.height,format,syncPath,syncHome,syncsOriginal:!!syncPath&&('paintId'in source?syncsOriginal:true),note,source:'path'in source?{path:resolve(source.path)}:source};
 }
 const assertRevision=(actual:string,wanted?:string)=>{if(wanted&&actual!==wanted)throw fail(409,'原图已更新，请重新选择区域。');};
 // A canvas already open on the phone must retain its latest strokes when
 // entering region mode. Save its composite once; later switches send patches.
 register('POST', '/api/paint/canvas', async (call, _context, upload) => {
    const headers: Record<string, string> = {};
    const { name: uploadName, mime: uploadMime, ...wireQuery } = call.query;
    const { threadId, paintId, revision, library, membership } = z.object({ threadId: uuid.optional(), paintId: uuid.optional(), revision: z.string().regex(/^[a-f0-9]{64}$/).optional(), library: z.literal('1').optional(), membership: z.literal('deferred').optional() }).strict().refine(value => !!value.paintId === !!value.revision).parse(wireQuery);
    let name: string;
    try {
        name = decodeURIComponent((uploadName === undefined ? undefined : encodeURIComponent(uploadName)) ?? 'Canvas.psd');
    }
    catch {
        throw fail(400, '画布名称无效。');
    }
    if (!name || name.length > 240 || /[/\\\u0000-\u001f]/u.test(name))
        throw fail(400, '画布名称无效。');
    const bytes = upload;
    if (!Buffer.isBuffer(bytes) || !bytes.length)
        throw fail(400, '未收到当前画布。');
    let png: Buffer = bytes;
    if (bytes.subarray(0, 4).toString() === '8BPS') {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const temporary = join(directory, `canvas-${randomUUID()}.psd`);
        await writeFile(temporary, bytes, { mode: 0o600 });
        try {
            png = (await exec(process.env.UW_PDF_PYTHON ?? resolve(options.dataDir, 'pdf-editor-venv/bin/python'), [documentWorker(options.projectRoot,'paint-patch.py'), temporary, '--canvas'], { encoding: 'buffer', timeout: 30000, maxBuffer: 110 * 1024 * 1024 })).stdout;
        }
        catch {
            throw fail(422, '当前画布无法生成总览，或超过 2500 万像素。分层作品仍保留在下载文件和作品中。');
        }
        finally {
            await rm(temporary, { force: true });
        }
    }
    try {
        const meta = await sharp(png, { limitInputPixels: 25000000 }).metadata();
        if (!['png', 'jpeg', 'webp'].includes(meta.format ?? '') || (meta.pages ?? 1) > 1)
            throw Error('Unsupported canvas');
        png = await sharp(png, { limitInputPixels: 25000000 }).rotate().toColourspace('srgb').ensureAlpha().png().toBuffer();
    }
    catch {
        throw fail(422, '当前画布无法生成总览，请保留保存的作品。');
    }
    if (paintId || library) {
        if (!options.paintSpace)
            throw fail(503, 'PS 作品空间暂不可用。');
        let saveName = name.replace(/\.[^.]+$/, '') + '.png', note: string | undefined, forcePrivate = false;
        if (paintId) {
            const current = await options.paintSpace.read(paintId);
            if (current.revision !== revision)
                throw fail(409, '作品已更新，请重新打开后再选择区域。');
            const pngMeta = await sharp(png).metadata();
            if (current.info.width !== pngMeta.width || current.info.height !== pngMeta.height)
                throw fail(409, '画布尺寸已改变，不能准确回写原图。');
            if (['png', 'jpeg', 'webp'].includes(current.info.format)) {
                saveName = current.name;
                forcePrivate = current.info.depth !== 'uchar';
                const original = await image(current.bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer(), pixels = await sharp(png).toColourspace('srgb').ensureAlpha().raw().toBuffer();
                if (original.equals(pixels))
                    png = current.bytes;
                else if (current.info.format === 'jpeg')
                    png = await sharp(png).flatten({ background: '#ffffff' }).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toBuffer();
                else if (current.info.format === 'webp')
                    png = await sharp(png).webp({ lossless: true, exact: true }).toBuffer();
            }
            else {
                forcePrivate = true;
                note = 'PSD 分层原文件已保留；局部绘画使用同一 PS 作品的完整分辨率 PNG 主图。';
            }
        }
        const entry = await options.paintSpace.upload(png, saveName, paintId ? { id: paintId, revision: revision!, forcePrivate, note } : undefined, membership ?? 'member'), saved = await options.paintSpace.read(entry.id);
        return json({ name: entry.name, path: saved.path, source: entry.source, revision: entry.revision, syncsOriginal: entry.syncsOriginal, entry, format: entry.format, note: entry.note }, paintId ? 200 : 201, headers);
    }
    const root = (await checkedPaintPath(home)).root, pictures = join(root, 'Pictures');
    await mkdir(pictures, { recursive: true });
    await checkedPaintPath(home, pictures);
    const outputDir = join(pictures, 'Mac Butler');
    await mkdir(outputDir, { recursive: true });
    await checkedPaintPath(home, outputDir);
    const outputName = `${name.replace(/\.[^.]+$/, '').slice(0, 70)}--画布-${digest(bytes).slice(0, 24)}.png`, path = join(outputDir, outputName);
    await writeFile(path, png, { flag: 'wx', mode: 0o600 }).catch(async (error) => { if (error.code !== 'EEXIST')
        throw error; if (digest(await readFile(path)) !== digest(png))
        throw fail(409, '已有画布副本发生变化，请重新保存作品。'); });
    const result: PaintComposite = { name: outputName, path };
    if (threadId && options.documents)
        try {
            result.document = await options.documents.open(threadId, path);
        }
        catch {
            result.note = '总图已保存在电脑，暂未加入 M。';
        }
    return json(result, 201, headers);
});
 register('GET', '/api/paint/source', async (call, _context, upload) => {
    const headers: Record<string, string> = {};
    const wireQuery = call.query;
    const query = sourceQuery.parse(wireQuery), file = await read(query.source, query.live === '1');
    headers["Cache-Control"] = "no-store";
    return json({ name: file.name, width: file.width, height: file.height, revision: file.revision, source: file.source, syncsOriginal: file.syncsOriginal, format: file.format, note: file.note, overviewUrl: `/api/paint/overview?source=${encodeURIComponent(JSON.stringify(file.source))}&revision=${file.revision}${query.live ? "&live=1" : ""}${query.overviewScale === undefined ? "&overviewSize=" + query.overviewSize : "&overviewScale=" + query.overviewScale}` }, 200, headers);
});
 register('GET', '/api/paint/overview', async (call, _context, upload) => {
    const headers: Record<string, string> = {};
    const wireQuery = call.query;
    const query = sourceQuery.parse(wireQuery), file = await read(query.source, query.live === '1');
    assertRevision(file.revision, query.revision);
    headers["Cache-Control"] = "no-store";
    const size = query.overviewScale === undefined ? { width: query.overviewSize, height: query.overviewSize } : paintOverviewDimensions(file, query.overviewScale);
    return remoteBytes(await image(file.bytes).resize({ width: size.width, height: size.height, fit: "inside", withoutEnlargement: true }).webp({ quality: query.overviewScale === 1 ? 90 : 72 }).toBuffer(), "image/webp", headers);
});
 register('POST', '/api/paint/regions', async (call, _context, upload) => {
    const headers: Record<string, string> = {};
    const wireQuery = call.query;
    const input = requestSchema.parse(call.body), file = await read(input.source, input.syncOriginal);
    assertRevision(file.revision, input.revision);
    const r = input.rect;
    if (r.x + r.width > file.width || r.y + r.height > file.height)
        throw fail(400, '选区超出原图。');
    const id = randomUUID(), folder = join(directory, id), name = `${basename(file.name).replace(/\.[^.]+$/, '').slice(0, 80)}--region-${id}.png`;
    const original = await image(file.bytes).extract({ left: r.x, top: r.y, width: r.width, height: r.height }).png().toBuffer();
    const pixelWidth = Math.ceil(r.width * input.scale), pixelHeight = Math.ceil(r.height * input.scale);
    const bytes = input.scale === 1 ? original : await sharp(original).resize({ width: pixelWidth, height: pixelHeight, fit: 'fill' }).png().toBuffer();
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await writeFile(join(folder, 'region.png'), bytes, { mode: 0o600 });
    if (input.scale !== 1)
        await writeFile(join(folder, 'region-original.png'), original, { mode: 0o600 });
    const manifest: Manifest = { ...input, source: file.source, name: file.name, width: file.width, height: file.height, ...((input.syncOriginal || 'paintId' in input.source) && file.syncPath ? { syncPath: file.syncPath } : {}) };
    await writePaintJournal(join(folder, 'manifest.json'), manifest);
    return json({ id, name, rect: r, scale: input.scale, pixelWidth, pixelHeight, imageUrl: `/api/paint/regions/${id}/image`, syncsOriginal: !!manifest.syncPath && file.syncsOriginal }, 201, headers);
});
 register('GET', '/api/paint/regions/:id/image', async (call, _context, upload) => {
    const headers: Record<string, string> = {};
    const wireQuery = call.query;
    const id = uuid.parse(call.params.id);
    return remoteBytes(await readFile(join(directory, id, "region.png")).catch(() => { throw fail(404, "局部画布已不可用，请重新选择。"); }), "image/png", headers);
});
 async function compose(id:string,patch:Buffer,expectedRevision?:string):Promise<PaintComposite>{
  const folder=join(directory,id);
  const stored=JSON.parse(await readFile(join(folder,'manifest.json'),'utf8').catch(()=>{throw fail(404,'局部画布已不可用，请重新选择。');})) as Manifest;
  const run=()=>composeRegion(id,patch,stored,expectedRevision);
  return stored.syncPath?withPaintOriginalLock(directory,stored.syncPath,run):run();
 }
 async function composeRegion(id:string,patch:Buffer,stored:Manifest,expectedRevision?:string):Promise<PaintComposite>{
  const folder=join(directory,id),input=requestSchema.parse({source:stored.source,revision:stored.revision,rect:stored.rect,scale:stored.scale});
  const pixelWidth=Math.ceil(input.rect.width*input.scale),pixelHeight=Math.ceil(input.rect.height*input.scale);
  const file=await read(stored.syncPath&&!('paintId'in input.source)?{path:stored.syncPath}:input.source),receiptPath=join(folder,`commit-${digest(patch)}.json`),latestPath=join(folder,'latest-commit.json');
  let latest:Commit|undefined;
  const commit=async(path:string):Promise<Commit|undefined>=>{try{return JSON.parse(await readFile(path,'utf8'));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}};
  const finish=async(value:Commit)=>{
   if(!value.complete){
    await includeDocument(value.response,input.source);value.complete=true;
    await writePaintJournal(receiptPath,value);await writePaintJournal(latestPath,value);
   }
   return value.response;
  };
  if(stored.syncPath){
   if(!file.syncPath||file.syncPath!==stored.syncPath)throw fail(409,'原图位置或写入权限已改变，请重新选择。');
   const receipt=await commit(receiptPath);
   if(receipt?.afterRevision===file.revision){
    if(expectedRevision&&expectedRevision!==receipt.beforeRevision&&expectedRevision!==receipt.afterRevision)throw fail(409,'原图版本已改变，请重新选择区域。');
    return finish(receipt);
   }
   assertRevision(file.revision,expectedRevision);
   latest=await commit(latestPath);
   // A staged journal also recovers a crash immediately before/after rename.
   const accepted=latest?(latest.afterRevision===file.revision?latest.afterRevision:latest.complete?latest.afterRevision:latest.beforeRevision):input.revision;
   assertRevision(file.revision,accepted);
   // Only an explicit current-version save may reuse an earlier reduced patch.
   // Otherwise a late retry could silently undo a more recent painting.
   if(receipt?.complete&&(input.scale===1||!expectedRevision))throw fail(409,'此保存记录已有更新，请重新选择区域。');
  }else {assertRevision(file.revision,expectedRevision);assertRevision(file.revision,input.revision);}
  if(file.width!==stored.width||file.height!==stored.height)throw fail(409,'原图尺寸已改变，请重新选择区域。');
  let png=patch;
  if(patch.subarray(0,4).toString()==='8BPS'){
   const temporary=join(folder,`patch-${randomUUID()}.psd`);await writeFile(temporary,patch,{mode:0o600});
   try{png=(await exec(process.env.UW_PDF_PYTHON??resolve(options.dataDir,'pdf-editor-venv/bin/python'),[documentWorker(options.projectRoot,'paint-patch.py'),temporary,String(pixelWidth),String(pixelHeight)],{encoding:'buffer',timeout:20000,maxBuffer:24*1024*1024})).stdout;}
   catch{throw fail(422,'局部作品尺寸已改变，或 PSD 合成图无法读取。请按原选区尺寸导出 PNG 后重试。');}
   finally{await rm(temporary,{force:true});}
  }
  const meta=await sharp(png,{limitInputPixels:2048*2048}).metadata();
  if(meta.width!==pixelWidth||meta.height!==pixelHeight||(meta.pages??1)>1)throw fail(409,'局部作品尺寸已改变，不能准确放回原图。');
  const patchPixels=await sharp(png,{limitInputPixels:2048*2048}).toColourspace('srgb').ensureAlpha().raw().toBuffer();
  let regionPixels:Buffer=patchPixels;
  if(input.scale!==1){
   const [originalCrop,baseline]=await Promise.all(['region-original.png','region.png'].map(async name=>sharp(await readFile(join(folder,name)),{limitInputPixels:2048*2048}).toColourspace('srgb').ensureAlpha().raw().toBuffer()));
   regionPixels=restorePaintRegion(originalCrop,baseline,patchPixels,input.rect.width,input.rect.height,pixelWidth,pixelHeight);
  }
  // Copy only selected rows. Blending the entire image premultiplies alpha and
  // rounds untouched semi-transparent pixels (and discards hidden RGB).
  const original=await image(file.bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const rowBytes=input.rect.width*4;let unchanged=true;
  for(let y=0;y<input.rect.height;y++){
   const offset=((input.rect.y+y)*original.info.width+input.rect.x)*4,row=regionPixels.subarray(y*rowBytes,(y+1)*rowBytes);
   if(!original.data.subarray(offset,offset+rowBytes).equals(row))unchanged=false;
   row.copy(original.data,offset);
  }
  // Identical exported pixels must not accumulate JPEG losses merely because
  // the editor changed export metadata/compression and therefore the file hash.
  if(latest?.afterRevision===file.revision&&latest.pixelsRevision===digest(patchPixels))unchanged=true;
  const encoded=sharp(original.data,{raw:{width:original.info.width,height:original.info.height,channels:4}});
  if(stored.syncPath){
   const result=unchanged?file.bytes:await(file.format==='jpeg'?encoded.flatten({background:'#ffffff'}).jpeg({quality:100,chromaSubsampling:'4:4:4'}):file.format==='webp'?encoded.webp({lossless:true,exact:true}):encoded.png()).toBuffer();
   const response:PaintComposite={name:file.name,path:stored.syncPath,source:input.source,revision:digest(result),syncsOriginal:file.syncsOriginal,format:file.format,unchanged,...(file.note?{note:file.note}:{})};
   const value:Commit={beforeRevision:file.revision,afterRevision:response.revision!,pixelsRevision:digest(patchPixels),response};
   if(unchanged){await writePaintJournal(receiptPath,value);await writePaintJournal(latestPath,value);}
   else{
    response.backupPath=join(folder,`original-${file.revision}.${file.format==='jpeg'?'jpg':file.format}`);
    await replacePaintOriginal({home:file.syncHome,path:stored.syncPath,before:file.bytes,after:result,backupPath:response.backupPath,prepare:async()=>{await writePaintJournal(receiptPath,value);await writePaintJournal(latestPath,value);}});
   }
   return finish(value);
  }
  if('paintId'in input.source&&options.paintSpace){
   const result=await encoded.png().toBuffer(),entry=await options.paintSpace.upload(result,file.name.replace(/\.[^.]+$/,'')+'.png',{id:input.source.paintId,revision:file.revision,forcePrivate:true,note:'原图已保留，当前修改保存在同一 PS 作品的主图中。'}),saved=await options.paintSpace.read(entry.id);
   // The same region follows its new private working master on later saves.
   await writePaintJournal(join(folder,'manifest.json'),{...stored,revision:entry.revision,syncPath:saved.path});
   return {name:entry.name,path:saved.path,source:entry.source,revision:entry.revision,syncsOriginal:entry.syncsOriginal,format:'png',entry,note:entry.note};
  }
  const root=(await checkedPaintPath(home)).root,pictures=join(root,'Pictures');
  await mkdir(pictures,{recursive:true});await checkedPaintPath(home,pictures);
  const outputDir=join(pictures,'Mac Butler');await mkdir(outputDir,{recursive:true});await checkedPaintPath(home,outputDir);
  const name=`${file.name.replace(/\.[^.]+$/,'').slice(0,70)}--局部绘画-${id.slice(0,8)}-${digest(patch).slice(0,12)}.png`,path=join(outputDir,name);
  const result=await encoded.png().toBuffer();
  await writeFile(path,result,{flag:'wx',mode:0o600}).catch(async error=>{if(error.code!=='EEXIST')throw error;if(digest(await readFile(path))!==digest(result))throw fail(409,'已有结果不完整，请重新保存为新的局部作品。');});
  const response:PaintComposite={name,path,source:{path},revision:digest(result),syncsOriginal:false,format:'png'};
  await includeDocument(response,input.source);
  return response;
 }
 async function includeDocument(response:PaintComposite,source:PaintSource){
  if('paintId'in source&&options.paintSpace){response.entry=(await options.paintSpace.read(source.paintId)).entry;response.source=source;return;}
  if('threadId'in source&&options.documents){
   try{response.document=await options.documents.open(source.threadId,response.path);response.source={threadId:source.threadId,documentId:response.document.id,revision:0};}
   catch{response.note=[response.note,'总图已保存在电脑，暂未加入 M。'].filter(Boolean).join(' ');}
  }
 }
 register('POST', '/api/paint/regions/:id/compose', async (call, _context, upload) => {
    const headers: Record<string, string> = {};
    const { name: uploadName, mime: uploadMime, ...wireQuery } = call.query;
    const id = uuid.parse(call.params.id);
    if (!Buffer.isBuffer(upload) || !upload.length)
        throw fail(400, '请选择保存后的局部作品。');
    const { expectedRevision } = z.object({ expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional() }).strict().parse(wireQuery);
    const key = id + ':' + digest(upload) + ':' + (expectedRevision ?? '');
    let pending = locks.get(key);
    if (!pending) {
        pending = compose(id, upload, expectedRevision);
        locks.set(key, pending);
    }
    try {
        return json(await pending, 200, headers);
    }
    finally {
        if (locks.get(key) === pending)
            locks.delete(key);
    }
});
 return handlers;
}

export function paintRegionRoutes(options:{dataDir:string;projectRoot:string;home?:string;onRuntime?:RuntimeObserver;documents?:UwDocuments;paintSpace?:PaintSpace}){return domainRouter(createPaintRegionHandlers(options),PAINT_CONTRACTS,'/api/paint');}
