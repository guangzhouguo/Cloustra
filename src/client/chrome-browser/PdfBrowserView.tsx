import {uiText} from '../language';
import {useEffect,useRef,useState} from 'react';
import type {PDFDocumentLoadingTask} from 'pdfjs-dist';
import type {PDFViewer} from 'pdfjs-dist/types/web/pdf_viewer';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/web/pdf_viewer.css';
import './pdf-browser.css';

/** Optional local reader. Website/PDF scripting is not instantiated; text,
 * links, page virtualization and native scrolling use Mozilla PDF.js. */
export function PdfBrowserView({blob,zoom,onZoom,onNavigate}:{blob:Blob;zoom:number;onZoom:(factor:number)=>void;onNavigate:(url:string)=>void}){
 const container=useRef<HTMLDivElement>(null),pages=useRef<HTMLDivElement>(null),viewer=useRef<PDFViewer|undefined>(undefined),scale=useRef<()=>void>(()=>{}),latest=useRef({zoom,onZoom,onNavigate});latest.current={zoom,onZoom,onNavigate};
 const [error,setError]=useState(''),[ready,setReady]=useState(false);
 useEffect(()=>{
  let cancelled=false,task:PDFDocumentLoadingTask|undefined,view:PDFViewer|undefined;setError('');setReady(false);
  const resize=new ResizeObserver(()=>scale.current());resize.observe(container.current!);
  const link=(event:MouseEvent)=>{const anchor=event.target instanceof Element?event.target.closest('a[href]'):null,href=anchor?.getAttribute('href');if(!href||href.startsWith('#'))return;try{const url=new URL(href);event.preventDefault();if(['http:','https:'].includes(url.protocol))latest.current.onNavigate(url.href);}catch{event.preventDefault();}};
  container.current!.addEventListener('click',link);
  void(async()=>{
   const pdf=await import('pdfjs-dist/legacy/build/pdf.mjs');if(cancelled)return;pdf.GlobalWorkerOptions.workerSrc=pdfWorkerUrl;
   // The web viewer consumes the same core module installed above.
   const {PDFViewer,PDFLinkService,EventBus}=await import('pdfjs-dist/web/pdf_viewer.mjs');if(cancelled)return;
   const bus=new EventBus(),links=new PDFLinkService({eventBus:bus,externalLinkTarget:2});
   view=new PDFViewer({container:container.current!,viewer:pages.current!,eventBus:bus,linkService:links,textLayerMode:1,annotationMode:pdf.AnnotationMode.ENABLE,maxCanvasPixels:2000000,enableDetailCanvas:false});viewer.current=view;links.setViewer(view);
   scale.current=()=>{if(cancelled||!view?.pdfDocument)return;const page=view.currentPageNumber;view.currentScaleValue='page-width';view.currentScale=view.currentScale*Math.max(.5,Math.min(2,latest.current.zoom));if(view.currentPageNumber!==page)view.currentPageNumber=page;};
   bus.on('pagesinit',()=>scale.current());bus.on('pagerendered',(event:{error?:unknown})=>{if(!cancelled){if(event.error)setError('PDF 页面暂时无法绘制，请重新打开。');else setReady(true);}});
   const assets=import.meta.env.DEV?new URL('/assets/pdfjs/',location.href).href:new URL(/* @vite-ignore */'pdfjs/',import.meta.url).href;
   task=pdf.getDocument({data:new Uint8Array(await blob.arrayBuffer()),cMapUrl:assets+'cmaps/',cMapPacked:true,standardFontDataUrl:assets+'standard_fonts/',wasmUrl:assets+'wasm/',enableXfa:false});
   const document=await task.promise;if(cancelled){await task.destroy();return;}links.setDocument(document);view.setDocument(document);
  })().catch(()=>{if(!cancelled)setError('PDF 暂时无法打开，请重新读取文档。');});
  return()=>{cancelled=true;resize.disconnect();container.current?.removeEventListener('click',link);scale.current=()=>{};viewer.current=undefined;view?.setDocument(null as any);void task?.destroy().catch(()=>{});};
 },[blob]);
 useEffect(()=>scale.current(),[zoom]);
 useEffect(()=>{
  const element=container.current!;let distance=0;
  const span=(touches:TouchList)=>Math.hypot(touches[0].clientX-touches[1].clientX,touches[0].clientY-touches[1].clientY);
  const start=(event:TouchEvent)=>{if(event.touches.length===2){distance=span(event.touches);event.preventDefault();}};
  const move=(event:TouchEvent)=>{if(event.touches.length!==2||!distance)return;event.preventDefault();const next=span(event.touches),factor=next/distance;if(Number.isFinite(factor)&&factor>0)latest.current.onZoom(factor);distance=next;};
  const end=()=>{distance=0;};element.addEventListener('touchstart',start,{passive:false});element.addEventListener('touchmove',move,{passive:false});element.addEventListener('touchend',end);element.addEventListener('touchcancel',end);
  return()=>{element.removeEventListener('touchstart',start);element.removeEventListener('touchmove',move);element.removeEventListener('touchend',end);element.removeEventListener('touchcancel',end);};
 },[]);
 return <div className="browser-pdf" data-pdf-ready={ready?'true':'false'}><div ref={container} className="browser-pdf-scroll" data-pdf-scroll><div ref={pages} className="pdfViewer"/></div>{error&&<p className="browser-pdf-message" role="alert">{uiText(error)}</p>}{!ready&&!error&&<p className="browser-pdf-message" role="status">{uiText('正在打开 PDF…')}</p>}</div>;
}
