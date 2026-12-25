import {retainOriginalPdf} from './pdf-original-cache';
import {getAccessSignal} from './api';
import {useEffect,useRef} from 'react';
import {useToolWindowEnvironment} from './tool-window-environment';
import type {RenderTask} from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

type PdfPageProps={blob:Blob;page:number;className:string;onLoad:()=>void;onError:()=>void};

export function PdfOriginalPage({blob,page,className,onLoad,onError}:PdfPageProps){
 const {document:display}=useToolWindowEnvironment();
 const host=useRef<HTMLDivElement>(null);
 const callbacks=useRef({onLoad,onError});
 callbacks.current={onLoad,onError};

 useEffect(()=>{
  const container=host.current!;
  let cancelled=false,release:(()=>void)|undefined,render:RenderTask|undefined;
  async function draw(){
   const [pdf,bytes]=await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'),blob.arrayBuffer()]);
   if(cancelled)return;
   pdf.GlobalWorkerOptions.workerSrc=pdfWorkerUrl;
   const assets=import.meta.env.DEV?new URL('/assets/pdfjs/',location.href).href:new URL(/* @vite-ignore */'pdfjs/',import.meta.url).href;
   // FontFace registrations belong to one document. Bind them to the window that paints this page.
   const lease=retainOriginalPdf(blob,async()=>pdf.getDocument({ownerDocument:display,data:new Uint8Array(bytes),cMapUrl:assets+'cmaps/',cMapPacked:true,standardFontDataUrl:assets+'standard_fonts/',wasmUrl:assets+'wasm/'}),getAccessSignal(),display);release=lease.release;
   if(cancelled){release();return;}
   const document=await lease.document;
   if(cancelled)return;
   const source=await document.getPage(page);
   if(cancelled)return;
   const unit=source.getViewport({scale:1});
   const width=Math.max(2000,container.clientWidth*Math.min(3,display.defaultView?.devicePixelRatio||1));
   const scale=Math.min(width/unit.width,Math.sqrt(4_000_000/(unit.width*unit.height)));
   const viewport=source.getViewport({scale});
   const canvas=display.createElement('canvas');
   canvas.width=Math.ceil(viewport.width);
   canvas.height=Math.ceil(viewport.height);
   canvas.setAttribute('aria-label',`第 ${page} 页原 PDF`);
   Object.assign(canvas.style,{width:'100%',height:'100%',display:'block'});
   render=source.render({canvas,viewport});
   await render.promise;
   if(cancelled||container.ownerDocument!==display)return;
   // Keep the previous painted page visible while the destination window loads its fonts.
   container.replaceChildren(canvas);
   callbacks.current.onLoad();
  }
  void draw().catch(()=>{if(!cancelled)callbacks.current.onError();});
  return()=>{cancelled=true;render?.cancel();release?.();};
 },[blob,page,display]);
 return <div ref={host} className={className} style={{width:'100%',height:'100%',pointerEvents:'none'}}/>;
}
