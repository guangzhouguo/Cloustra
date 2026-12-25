import {uiText} from './language';
import {BackButton} from './BackButton';
import {useEffect,useRef,useState} from 'react';
import type {UwDocument} from '../shared/uw-documents';
import {apiFile,apiPost,apiImage,composePaintRegion,savePaintCanvasSource,uploadPaintWork,uploadUwDocument,errorText} from './api';
import {PaintPackageControls} from './PaintPackageControls';
import {MobileApplicationSwitcher} from './MobileApplicationSwitcher';
import {Icon} from './icons';
import {PaintLibrary,PAINT_ACCEPT,validatePaintFile} from './paint-library';
import {blankPaintFile,bridgePaintPen,bridgePaintToolTouch,bridgePaintVisibleArea,capturePaintSaves,openPaintFile,paintKey,paintReady,savePaintFile} from './paint-engine';
import {PaintViewport,useCompactPaint,type PaintToolPosition} from './PaintViewport';
import type {PaintRegion as Region,PaintSource as RegionSource,PaintLibraryEntry} from '../shared/paint';
import {selectPaintTool,setPaintCursor,layeredRegionBackdrop,setPaintPanels,clearRegionView,configureRegionView,loadRegionPreview,overviewPlaceholder,readRegionView,regionSelectMode,type RegionPreview,type RegionView} from './paint-region-engine';
import {PaintFiles} from './PaintFiles';
import {PaintHostProject} from './PaintHostProject';
import {PaintQualityPanel} from './PaintQualityPanel';
import {documentBase} from './uw-document-client';
import {MAGIC_SPACE_CHANGED} from './magic-space-client';
import {readPaintQuality,savePaintQuality,paintSelection,type PaintQuality} from './paint-quality';
import './paint.css';

export interface PaintSource {id:number;document:UwDocument}
export function PaintEditor({active,source,path}:{path:string;active:boolean;source:PaintSource|null}) {
  const [started,setStarted]=useState(false),[ready,setReady]=useState(false),[error,setError]=useState(''),[note,setNote]=useState('');
  const [projectOpen,setProjectOpen]=useState(false);
  const [files,setFiles]=useState(false),[activeRegion,setActiveRegion]=useState<string|null>(null),[syncing,setSyncing]=useState(false),[selecting,setSelecting]=useState(false),[hasOverview,setHasOverview]=useState(false);
  const [quality,setQuality]=useState(readPaintQuality),[qualityOpen,setQualityOpen]=useState(false);
  const loadPreview=(value:RegionSource,signal?:AbortSignal,settings=quality)=>loadRegionPreview(value,signal,settings.overviewScale);
  const overview=useRef<{preview:RegionPreview;marker:string;region:Region|null}|null>(null);
  const regionTransfer=useRef<AbortController|null>(null),syncingRef=useRef(false);
  useEffect(()=>()=>regionTransfer.current?.abort(),[]);
  const canvasOrigin=useRef<{source:RegionSource;name:string;displayName?:string}|null>(null);
  const currentWork=useRef<{entry:PaintLibraryEntry;engineName:string}|null>(null);
  const localWork=useRef<{id:string;name:string;engineName:string}|null>(null);
  const nativeSaveRef=useRef<(file:File)=>Promise<void>>(async()=>{});
  const compact=useCompactPaint();
  const [toolPosition,setToolPosition]=useState<PaintToolPosition|null>(null),[activeTool,setActiveTool]=useState('');

  const showTools=(side:PaintToolPosition['side'])=>{setToolPosition(previous=>({side,request:(previous?.request??0)+1}));};
  const [menu,setMenu]=useState(false),[newCanvas,setNewCanvas]=useState(false),[size,setSize]=useState(1024),[attempt,setAttempt]=useState(0);
  const [library]=useState(()=>new PaintLibrary());
  const frame=useRef<HTMLIFrameElement>(null),picker=useRef<HTMLInputElement>(null),lastSource=useRef<number|null>(null);
  const transitionFrame=useRef<HTMLCanvasElement>(null);
  const transitionTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const holdFrame=(nextPreview?:RegionPreview)=>{
    try{
      const current=frame.current,cover=transitionFrame.current,preview=nextPreview??overview.current?.preview;
      if(!current||!cover||!preview)return;
      const view=readRegionView(current);if(!view?.camera||!view.screen)return;
      if(transitionTimer.current)clearTimeout(transitionTimer.current);
      const stage=cover.parentElement!.getBoundingClientRect(),bounds=current.getBoundingClientRect(),ratio=window.devicePixelRatio||1;
      cover.width=Math.round(stage.width*ratio);cover.height=Math.round(stage.height*ratio);
      const ctx=cover.getContext('2d');if(!ctx)return;
      // WebGL discards its drawing buffer after presentation. Reuse the decoded
      // overview instead, aligned to the same original-space camera.
      const bitmap=document.createElement('canvas');bitmap.width=preview.width;bitmap.height=preview.height;
      bitmap.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(preview.rgba),preview.width,preview.height),0,0);
      const [sx,sy,sw,sh]=view.screen,[cx,cy,zoom]=view.camera,dx=bounds.left-stage.left,dy=bounds.top-stage.top;
      ctx.scale(ratio,ratio);ctx.beginPath();ctx.rect(dx+sx,dy+sy,sw,sh);ctx.clip();ctx.fillStyle='#262626';ctx.fillRect(dx+sx,dy+sy,sw,sh);
      ctx.drawImage(bitmap,dx+sx+sw/2-cx*zoom,dy+sy+sh/2-cy*zoom,preview.meta.width*zoom,preview.meta.height*zoom);
      cover.style.transition='none';cover.style.opacity='1';
    }catch{/* Keep the current native frame if the transition preview is unavailable. */}
  };
  const releaseFrame=()=>{
    if(transitionTimer.current)clearTimeout(transitionTimer.current);
    transitionTimer.current=setTimeout(()=>{requestAnimationFrame(()=>{const cover=transitionFrame.current;if(cover){cover.style.transition='opacity 180ms ease-out';cover.style.opacity='0';}});},400);
  };
  useEffect(()=>()=>{if(transitionTimer.current)clearTimeout(transitionTimer.current);},[]);
  useEffect(()=>{if(active)setStarted(true);else setFiles(false);},[active]);
  useEffect(()=>{
    if(!started)return;let dispose:(()=>void)|undefined,stopped=false;
    const began=Date.now();setReady(false);setError('');
    const timer=setInterval(()=>{
      if(stopped||!frame.current)return;
      if(paintReady(frame.current)){
        clearInterval(timer);dispose=capturePaintSaves(frame.current,file=>{
          if(stopped)return;
          if(!syncingRef.current)void nativeSaveRef.current(file).catch(e=>{if(!stopped)setError(`尚未同步到 PS M 空间，当前画布仍保留。${errorText(e)}`);});
        },e=>{if(!stopped)setError(errorText(e));});setReady(true);
      }else if(Date.now()-began>60000){clearInterval(timer);setError('画布未能启动，请重试。');}
    },200);
    return()=>{stopped=true;clearInterval(timer);dispose?.();};
  },[started,attempt,library]);
  useEffect(()=>{
    if(!ready||!frame.current)return;
    let cancelled=false;const current=frame.current;
    const show=!compact||!!toolPosition;
    void setPaintPanels(current,show).catch(e=>{if(!cancelled)setError(errorText(e));});
    return()=>{cancelled=true;};
  },[ready,compact,toolPosition]);
  useEffect(()=>{
    if(!ready||!frame.current)return;
    const current=frame.current;let stopped=false,timer:ReturnType<typeof setInterval>|undefined;
    let visible=true;try{visible=localStorage.getItem('butler.paint.cursor')!=='false';}catch{}
    void setPaintCursor(current,visible).then(()=>{
      if(stopped)return;
      timer=setInterval(()=>{try{const choice=readRegionView(current)?.cursorVisible;if(typeof choice==='boolean'&&choice!==visible){visible=choice;localStorage.setItem('butler.paint.cursor',String(choice));}}catch{}},500);
    }).catch(e=>{if(!stopped)setError(errorText(e));});
    return()=>{stopped=true;clearInterval(timer);};
  },[ready]);
  useEffect(()=>{if(ready&&frame.current)return bridgePaintVisibleArea(frame.current);},[ready]);
  useEffect(()=>{if(ready&&frame.current)return bridgePaintPen(frame.current);},[ready]);
  useEffect(()=>{if(ready&&toolPosition&&frame.current)return bridgePaintToolTouch(frame.current);},[ready,!!toolPosition]);
  const open=(file:File,origin?:RegionSource,entry?:PaintLibraryEntry,localId?:string)=>{try{if(!frame.current)throw Error('画布尚未就绪。');validatePaintFile(file);const local=!origin?{id:localId??crypto.randomUUID(),name:file.name,engineName:''}:null;const engineFile=entry?new File([file],file.name.replace(/(\.[^.]+)$/,`--ps-${entry.id}$1`),{type:file.type}):local?new File([file],file.name.replace(/(\.[^.]+)$/,`--local-${local.id}$1`),{type:file.type}):origin&&'documentId'in origin?new File([file],file.name.replace(/(\.[^.]+)$/,`--doc-${origin.documentId}$1`),{type:file.type}):file;localWork.current=local?{...local,engineName:engineFile.name}:null;openPaintFile(frame.current,engineFile);currentWork.current=entry?{entry,engineName:engineFile.name}:null;canvasOrigin.current=origin?{source:origin,name:engineFile.name,displayName:file.name}:null;setActiveRegion(null);overview.current=null;setHasOverview(false);setSelecting(false);void clearRegionView(frame.current).catch(()=>{});setNote(entry?'已加入 PS M 空间 · 编辑后保存同步':origin?'来自会话 M · 编辑后保存':'本地文件 · 保存后保留在此设备');setError('');return true;}catch(e){setError(errorText(e));return false;}};
  useEffect(()=>{
    if(!source||!ready||activeRegion||syncing||lastSource.current===source.id)return;
    const ctrl=new AbortController(),doc=source.document;
    const path=doc.kind==='image'?`${documentBase(doc.threadId,doc.id)}/download?revision=${doc.revision}`:`${documentBase(doc.threadId,doc.id)}/original/download`;
    setNote('正在打开 M 中的文件…');
    void apiFile(path,ctrl.signal).then(blob=>{if(!ctrl.signal.aborted){open(new File([blob],doc.name,{type:blob.type}),{threadId:doc.threadId,documentId:doc.id,revision:doc.revision});lastSource.current=source.id;}}).catch(e=>{if(!ctrl.signal.aborted){setError(errorText(e));setNote('');}});
    return()=>ctrl.abort();
  },[source,ready,activeRegion,syncing]);
  const command=(key:string,modifier=false)=>{try{if(frame.current)paintKey(frame.current,key,modifier);}catch(e){setError(errorText(e));}};
  const sameNativeName=(a:string,b:string)=>a.replace(/\.[^.]+$/,'')===b.replace(/\.[^.]+$/,'');
  const persistFull=async(file:File,signal?:AbortSignal)=>{
    const work=currentWork.current,local=localWork.current;
    if(local){if(!sameNativeName(local.engineName,file.name))throw Error('请选回当前本地作品的画布。');await library.save(new File([file],local.name.replace(/\.[^.]+$/,'')+(file.name.match(/\.[^.]+$/)?.[0]??'.psd'),{type:file.type}),undefined,local.id);setNote('已保存到此设备');return;}
    const origin=canvasOrigin.current?.source;
    if(!work&&origin&&'threadId'in origin){if(!sameNativeName(canvasOrigin.current!.name,file.name))throw Error('请先选回当前会话文件的画布。');await uploadUwDocument(origin.threadId,new File([file],(canvasOrigin.current!.displayName??file.name).replace(/\.[^.]+$/,'')+(file.name.match(/\.[^.]+$/)?.[0]??'.psd'),{type:file.type}));window.dispatchEvent(new CustomEvent(MAGIC_SPACE_CHANGED,{detail:{threadId:origin.threadId}}));setNote('已保存到原会话 M');return;}
    if(work&&!sameNativeName(work.engineName,file.name))throw Error('请先选回当前作品的画布，再保存。');
    const name=work?work.entry.name.replace(/\.[^.]+$/,'')+(file.name.match(/\.[^.]+$/)?.[0]??'.psd'):file.name;
    const saved=await uploadPaintWork(new File([file],name,{type:file.type}),work?{id:work.entry.id,revision:work.entry.revision}:undefined,signal);
    currentWork.current={entry:saved,engineName:file.name};canvasOrigin.current={source:saved.source,name:file.name};
    setNote(saved.note??'已同步到 PS M 空间');setError('');
  };
  const composeRegion=async(id:string,file:File,signal?:AbortSignal)=>{
    const context=overview.current;
    const result=await composePaintRegion(id,file,signal,context?.region?.id===id?context.preview.meta.revision:undefined);
    // Advance the known master immediately, even if the later preview request fails.
    if(result.revision&&overview.current?.region?.id===id){const current=overview.current;overview.current={...current,preview:{...current.preview,meta:{...current.preview.meta,revision:result.revision},source:result.source??current.preview.source}};}
    return result;
  };
  nativeSaveRef.current=async file=>{
    if(syncingRef.current)return;
    syncingRef.current=true;setSyncing(true);
    try{
      if(activeRegion){
        if(!file.name.includes(`--region-${activeRegion}.`))throw Error('请先选回正在绘画的局部文档。');
        const result=await composeRegion(activeRegion,file);await retainLocalComposite(result);if(!result.source)throw Error('保存结果缺少原图位置。');
        const preview=await loadPreview(result.source),context=overview.current;
        if(context?.region){overview.current={...context,preview};await configureRegionView(frame.current!,layeredRegionBackdrop(preview,context.region.rect),context.marker,[context.region.rect.x,context.region.rect.y],false,false,readRegionView(frame.current!)?.camera??null,undefined,context.region.scale??1);}
        setNote(localWork.current?'总图已更新 · 保存在此设备':'已更新总图 · 已同步到 M 空间');
      }else if(!hasOverview)await persistFull(file);
    }finally{syncingRef.current=false;setSyncing(false);}
  };
  const save=()=>{if(!ready||syncing||hasOverview&&!activeRegion)return;if(activeRegion){persistRegion();return;}void transfer(async(current,signal)=>{setNote('正在保存…');await persistFull(await savePaintFile(current,signal),signal);});};
  const importFile=(file:File,localId?:string)=>{
    if(!/\.(png|jpe?g|webp)$/i.test(file.name)){if(open(file,undefined,undefined,localId))setFiles(false);return;}
    void transfer(async(current,signal)=>{
      validatePaintFile(file);setNote('正在准备本地原图…');
      let preview:RegionPreview;
      try{const entry=await uploadPaintWork(file,undefined,signal,'deferred');preview=await loadPreview(entry.source,signal);}
      catch(error){if(signal.aborted)throw error;open(file,undefined,undefined,localId);setNote('本地编辑 · 恢复连接后可重新打开局部画布');return;}
      const id=localId??crypto.randomUUID();await showOverview(current,preview,signal,false,true);
      localWork.current={id,name:file.name,engineName:''};canvasOrigin.current=null;
      await library.save(file,undefined,id);setNote('本地原图 · 框选区域开始绘画');
    });
  };
  const create=async()=>{try{importFile(await blankPaintFile(size));setNewCanvas(false);}catch(e){setError(errorText(e));}};
  const setSelection=async(value:boolean)=>{
    const current=frame.current,context=overview.current;if(!current||!context)return;
    await regionSelectMode(current,context.marker,value);setSelecting(value);setToolPosition(null);
    setNote(value?'拖动框选，松手加载高清区域':'总览保留，选区内可高清绘画');
  };
  const transfer=async(action:(current:HTMLIFrameElement,signal:AbortSignal)=>Promise<void>)=>{
    if(!ready||syncingRef.current||!frame.current)return;
    const ctrl=new AbortController();regionTransfer.current=ctrl;syncingRef.current=true;setSyncing(true);setError('');setNewCanvas(false);setFiles(false);
    try{await action(frame.current,ctrl.signal);}
    catch(e){if(!ctrl.signal.aborted){setError(`当前画布和已保存作品仍保留。${errorText(e)}`);}}
    finally{releaseFrame();if(regionTransfer.current===ctrl)regionTransfer.current=null;syncingRef.current=false;if(!ctrl.signal.aborted)setSyncing(false);}
  };
  const retainLocalComposite=async(result:import('../shared/paint').PaintComposite,signal?:AbortSignal)=>{
    const local=localWork.current;if(!local||!result.entry)return;
    const blob=await apiFile(result.entry.downloadUrl+'?revision='+result.entry.revision,signal);
    await library.save(new File([blob],local.name.replace(/\.[^.]+$/,'')+'.png',{type:'image/png'}),undefined,local.id);
  };
  const savedSource=async(current:HTMLIFrameElement,signal:AbortSignal):Promise<RegionSource>=>{
    const file=await savePaintFile(current,signal);
    if(activeRegion&&!file.name.includes(`--region-${activeRegion}.`))throw Error('请先选回正在绘画的局部文档。');
    const savedOrigin=canvasOrigin.current,origin=savedOrigin&&savedOrigin.name.replace(/\.[^.]+$/,'')===file.name.replace(/\.[^.]+$/,'')?savedOrigin.source:null;
    const work=currentWork.current;
    if(!activeRegion&&work&&!sameNativeName(work.engineName,file.name))throw Error('请先选回当前作品的画布。');
    if(!activeRegion&&localWork.current&&!sameNativeName(localWork.current.engineName,file.name))throw Error('请先选回当前本地作品的画布。');
    const result=activeRegion?await composeRegion(activeRegion,file,signal):await savePaintCanvasSource(file,signal,origin&&'threadId'in origin?origin.threadId:undefined,work?{paintId:work.entry.id,revision:work.entry.revision}:origin&&'threadId'in origin?undefined:{library:true,membership:'deferred'});
    await retainLocalComposite(result,signal);
    if(result.entry&&work)currentWork.current={...work,entry:result.entry};
    signal.throwIfAborted();const doc=result.document;
    if(doc)window.dispatchEvent(new CustomEvent(MAGIC_SPACE_CHANGED,{detail:{threadId:doc.threadId}}));
    return result.source??(doc?{threadId:doc.threadId,documentId:doc.id,revision:doc.revision}:{path:result.path});
  };
  const showOverview=async(current:HTMLIFrameElement,preview:RegionPreview,signal:AbortSignal,closeCurrent:boolean,choose:boolean)=>{
    setToolPosition(null);
    const marker=`overview-${crypto.randomUUID()}`,file=await overviewPlaceholder(marker);signal.throwIfAborted();
    // File bytes and preview have arrived before replacing the old document.
    holdFrame(preview);if(closeCurrent){paintKey(current,'w',true);await new Promise(resolve=>setTimeout(resolve,100));}
    openPaintFile(current,file);
    await configureRegionView(current,preview,marker,[0,0],true,choose,null,signal);
    currentWork.current=null;
    overview.current={preview,marker,region:null};setHasOverview(true);setActiveRegion(null);setSelecting(choose);setToolPosition(null);
    setNote(choose?'拖动框选，松手加载高清区域':'总图已更新 · 选择下一块区域继续画');
  };
  const enterRegion=(value:RegionSource)=>void transfer(async(current,signal)=>{
    setNote('正在打开总览…');const preview=await loadPreview(value,signal);
    await showOverview(current,preview,signal,false,true);
    localWork.current=null;
  });
  const selectRegion=async()=>{
    if(overview.current){
      if(!activeRegion&&!selecting){await transfer(async(current,signal)=>{
        const context=overview.current!;setNote('正在更新总览…');const preview=await loadPreview(context.preview.source,signal),view=readRegionView(current);
        const sameSize=preview.meta.width===context.preview.meta.width&&preview.meta.height===context.preview.meta.height;
        await configureRegionView(current,preview,context.marker,[0,0],true,true,sameSize?view?.camera??null:null,signal);
        overview.current={...context,preview};setSelecting(true);setToolPosition(null);setNote('拖动框选，松手加载原图像素');
      });}else try{await setSelection(!selecting);}catch(e){setError(errorText(e));}return;
    }
    await transfer(async(current,signal)=>{
      setNote('正在准备当前画布的总览…');const next=await savedSource(current,signal),preview=await loadPreview(next,signal);
      await showOverview(current,preview,signal,true,true);
    });
  };
  const persistRegion=()=>void transfer(async(current,signal)=>{
    setNote('正在保存并同步…');const next=await savedSource(current,signal),preview=await loadPreview(next,signal),context=overview.current;
    if(context?.region){const {rect}=context.region,view=readRegionView(current);
      await configureRegionView(current,layeredRegionBackdrop(preview,rect),context.marker,[rect.x,rect.y],false,false,view?.camera??null,signal,context.region.scale??1);
      overview.current={...context,preview};setSelecting(false);
    }
    setNote(preview.meta.note??(localWork.current?'总图已更新 · 保存在此设备':'已更新总图 · 已同步到 M 空间'));
  });
  const returnOverview=()=>void transfer(async(current,signal)=>{
    setNote('正在保存并更新总图…');const next=await savedSource(current,signal),preview=await loadPreview(next,signal);
    await showOverview(current,preview,signal,true,false);
  });
  const openRegion=async(current:HTMLIFrameElement,preview:RegionPreview,region:Region,camera:RegionView['camera'],signal:AbortSignal)=>{
    const blob=await (region.layered?apiFile(region.imageUrl,signal):apiImage(region.imageUrl,signal,120000)),file=new File([blob],region.name,{type:region.layered?'application/octet-stream':'image/png'});signal.throwIfAborted();validatePaintFile(file);
    holdFrame(preview);setToolPosition(null);paintKey(current,'w',true);await new Promise(resolve=>setTimeout(resolve,100));openPaintFile(current,file);
    overview.current={preview,marker:region.id,region};setHasOverview(true);setActiveRegion(region.id);setSelecting(false);setToolPosition(null);await selectPaintTool(current,'brush');
    await configureRegionView(current,layeredRegionBackdrop(preview,region.rect),region.id,[region.rect.x,region.rect.y],false,false,camera,signal,region.scale??1);
    setNote(region.layered?'在 Mobile Paint 图层绘画 · 原图参考层只读':`局部 ${Math.round((region.scale??1)*100)}% · 换区域或返回总览时自动保存`);
  };
  const applyQuality=async(next:PaintQuality)=>{
    if(next.overviewScale===quality.overviewScale&&next.scale===quality.scale)return;
    if(!overview.current||!overview.current.region&&next.overviewScale===quality.overviewScale){setQuality(next);savePaintQuality(next);return;}
    await transfer(async(current,signal)=>{
      const context=overview.current!,view=readRegionView(current);setNote('正在调整清晰度…');
      const source=context.region&&next.scale!==quality.scale?await savedSource(current,signal):context.preview.source;
      const preview=await loadPreview(source,signal,next);
      if(context.region&&next.scale!==quality.scale){
        const rect=context.region.rect,selection=paintSelection([rect.x,rect.y,rect.width,rect.height],preview.meta,next.scale);
        const region=await apiPost<Region>('/api/paint/regions',{source:preview.source,revision:preview.meta.revision,...selection,syncOriginal:true},60000);
        signal.throwIfAborted();await openRegion(current,preview,region,view?.camera??null,signal);
      }else{
        holdFrame(preview);await configureRegionView(current,context.region?layeredRegionBackdrop(preview,context.region.rect):preview,context.marker,context.region?[context.region.rect.x,context.region.rect.y]:[0,0],!context.region,selecting,view?.camera??null,signal,context.region?.scale??1);
        overview.current={...context,preview};setNote('清晰度已调整 · 原图尺寸保持不变');
      }
      setQuality(next);savePaintQuality(next);
    });
  };
  const selectedRef=useRef<(view:RegionView)=>void>(()=>{});
  selectedRef.current=view=>{if(!view.selection||syncingRef.current)return;void transfer(async(current,signal)=>{
    const context=overview.current;if(!context||context.marker!==view.marker)return;
    const [x,y,width,height]=view.selection!;
    await regionSelectMode(current,context.marker,false);setSelecting(false);setNote(context.region?'正在保存并切换区域…':'正在加载高清区域…');
    const preview=await loadPreview(context.region?await savedSource(current,signal):context.preview.source,signal);
    if(!context.region&&(preview.meta.width!==context.preview.meta.width||preview.meta.height!==context.preview.meta.height))throw Error('原图尺寸已改变，请重新点选区域。');
    const selection=paintSelection([x,y,width,height],preview.meta,quality.scale);
    const region=await apiPost<Region>('/api/paint/regions',{source:preview.source,revision:preview.meta.revision,...selection,syncOriginal:true},60000);
    signal.throwIfAborted();await openRegion(current,preview,region,view.camera,signal);
  });};
  useEffect(()=>{
    if(!ready||!hasOverview||!active)return;
    const timer=setInterval(()=>{if(!frame.current||syncingRef.current)return;try{const view=readRegionView(frame.current);if(view?.selection)selectedRef.current(view);}catch{}},100);
    return()=>clearInterval(timer);
  },[ready,hasOverview,active]);
  useEffect(()=>{
    if(!ready||!active)return;
    const timer=setInterval(()=>{if(!frame.current)return;try{const key=readRegionView(frame.current)?.toolKey;if(key)setActiveTool(key);}catch{}},120);
    return()=>clearInterval(timer);
  },[ready,active]);
  const canvasTool=async(key:string,returnToCanvas=false)=>{
    if(!frame.current||syncingRef.current)return;
    try{
      if(returnToCanvas)setToolPosition(null);
      await setPaintPanels(frame.current,!compact||!returnToCanvas&&!!toolPosition);
      if(overview.current)await regionSelectMode(frame.current,overview.current.marker,false);
      setSelecting(false);
      const tool=key==='b'?'brush':key==='e'?'eraser':key==='h'?'hand':null;
      if(tool)await selectPaintTool(frame.current,tool);else command(key);
    }catch(e){setError(errorText(e));}
  };
  const returnCanvas=()=>{setToolPosition(null);if(frame.current)void setPaintPanels(frame.current,!compact).catch(e=>setError(errorText(e)));};
  const hostSource=overview.current?.preview.meta.layered?overview.current.preview.source:null;
  const hostId=hostSource&&'paintId'in hostSource?hostSource.paintId:null;
  const beforeHostExport=async()=>{
    if(syncingRef.current)throw Error('请等待当前保存完成。');
    if(activeRegion&&frame.current){syncingRef.current=true;setSyncing(true);try{await savedSource(frame.current,new AbortController().signal);}finally{syncingRef.current=false;setSyncing(false);}}
  };
  const brush=(key:string)=>void canvasTool(key);
  const move=()=>void canvasTool('h',true);
  return <section className="paint-workspace" aria-label={uiText('PS 绘画工作区')} hidden={!active}>
    <header className="paint-header">{activeRegion&&<BackButton disabled={!ready||syncing} onClick={returnOverview}>{uiText('返回总览')}</BackButton>}<button type="button" className="icon-button" aria-label={uiText('切换绘画应用')} aria-expanded={menu} onClick={()=>setMenu(v=>!v)}><Icon name="menu"/></button><div className="paint-title"><strong>PS</strong><small>{uiText('PhotoCraft · 试用版')}</small></div><div className="paint-primary">{activeRegion&&<button type="button" disabled={!ready||syncing} onClick={returnOverview}>{uiText('返回总览')}</button>}<button type="button" disabled={!ready||syncing||hasOverview&&!activeRegion} onClick={save}>{uiText('保存')}</button><button type="button" aria-expanded={files} onClick={()=>setFiles(v=>!v)}><Icon name="folder" size={16}/>{uiText('M 空间')}</button></div></header>
    {menu&&<div className="paint-navigation"><MobileApplicationSwitcher onChoose={()=>setMenu(false)}/><PaintPackageControls/><small>{uiText('浏览器绘画模块 · 非 Adobe Photoshop')}</small></div>}
    <div className="paint-toolbar" aria-label={uiText('绘画工具')}>{hostId&&<button type="button" disabled={syncing} onClick={()=>setProjectOpen(true)}>{uiText('工程图层')}</button>}<button type="button" disabled={!ready||syncing||!!activeRegion} onClick={()=>setNewCanvas(v=>!v)}>{uiText('新建')}</button><button type="button" disabled={!ready||syncing||!!activeRegion} onClick={()=>{setFiles(true);}}>{uiText('打开')}</button><button type="button" disabled={!ready||syncing} aria-pressed={selecting} onClick={()=>void selectRegion()}>{uiText('选区域')}</button><button type="button" disabled={!ready||syncing} aria-pressed={!selecting&&activeTool==='h'} onClick={move}>{uiText('移动')}</button><button type="button" disabled={!ready||syncing} aria-expanded={qualityOpen} onClick={()=>setQualityOpen(v=>!v)}>{uiText('精度')}</button><span/><button type="button" disabled={!ready||syncing} aria-pressed={!selecting&&activeTool==='b'} onClick={()=>brush('b')}>{uiText('画笔')}</button><button type="button" disabled={!ready||syncing} aria-pressed={!selecting&&activeTool==='e'} onClick={()=>brush('e')}>{uiText('橡皮')}</button><button type="button" disabled={!ready||syncing} onClick={()=>command('z',true)}>{uiText('撤销')}</button>{compact&&<button type="button" disabled={!ready||syncing} aria-expanded={toolPosition?.side==='start'} onClick={()=>showTools('start')}>{uiText('菜单')}</button>}<button type="button" disabled={!ready||syncing} aria-expanded={!!toolPosition} onClick={()=>{if(compact)showTools('end');else command('Tab');}} title={uiText('颜色与图层面板')}>{uiText('面板')}</button><button type="button" disabled={!ready||syncing} onClick={()=>command('0',true)}>{uiText('适合窗口')}</button></div>
    <input ref={picker} type="file" accept={PAINT_ACCEPT} hidden onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)importFile(file);}}/>
    {newCanvas&&<form className="paint-new" onSubmit={e=>{e.preventDefault();void create();}}><label>{uiText('画布尺寸')}<select value={size} onChange={e=>setSize(Number(e.target.value))}><option value={512}>512 × 512</option><option value={1024}>1024 × 1024</option><option value={2048}>2048 × 2048</option></select></label><button type="submit">{uiText('创建')}</button><button type="button" onClick={()=>setNewCanvas(false)}>{uiText('取消')}</button></form>}
    {qualityOpen&&<PaintQualityPanel value={quality} busy={syncing} original={overview.current?.preview.meta??null} region={overview.current?.region?.rect??null} onApply={applyQuality} onClose={()=>setQualityOpen(false)}/>}
    <PaintViewport path={path} frame={frame} started={started} attempt={attempt} position={toolPosition} onCanvas={returnCanvas}>
      <canvas ref={transitionFrame} className="paint-transition-frame" aria-hidden="true"/>
      {!ready&&<div className="paint-loading" role="status">{error?<><span>{uiText(error)}</span><button type="button" onClick={()=>setAttempt(v=>v+1)}>{uiText('重新打开画布')}</button></>:<><span className="paint-spinner"/>{uiText('正在打开画布')}<small>{uiText('正在读取已安装的绘画引擎')}</small></>}</div>}
    </PaintViewport>
    <footer className="paint-footer">{ready&&error?<span className="paint-error" role="alert">{uiText(error)}</span>:<span role="status">{hasOverview&&overview.current?uiText('原图 {0} × {1} · ', overview.current.preview.meta.width, overview.current.preview.meta.height):''}{note||uiText('在本机编辑 · 关闭页面前请保存')}</span>}<a href={path.replace(/index\.html$/,'release.json')} target="_blank" rel="noreferrer" aria-label={uiText('PhotoCraft 版本与来源')}>0.7.0</a></footer>
    {files&&<PaintFiles canOpen={ready&&!syncing&&!activeRegion} library={library} onOpen={open} onLocalOpen={(file,id)=>{importFile(file,id);return true;}} onRegion={value=>{setFiles(false);enterRegion(value);}} onDevice={()=>picker.current?.click()} onClose={()=>setFiles(false)}/>}


    {projectOpen&&hostId&&<PaintHostProject id={hostId} beforeExport={beforeHostExport} onClose={()=>setProjectOpen(false)}/>}
    {syncing&&<div className="paint-inline-sync" role="status"><span className="paint-spinner"/><strong>{uiText(note)}</strong><small>{uiText('画布位置保持不变')}</small></div>}
  </section>;
}
