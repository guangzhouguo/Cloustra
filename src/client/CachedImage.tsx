import {documentSurfaceVisible,watchDocumentSurface} from './app-surface-visibility';
import {useEffect,useRef,useState,type ImgHTMLAttributes} from 'react';
import {apiImage,getAccessSignal} from './api';
import {computerStorageKey} from './computer-scope';
import {documentReadCache} from './document-read-cache';
import {uploadedImagePreviews} from './uploaded-image-previews';

/** Callers supply only validated, versioned same-origin image paths. Blob URLs
 * belong to this mounted image; retained bytes belong to the bounded cache. */
export function CachedImage({src,onError,thumbnailOf,placeholderSrc,liveSource=false,onReadFailure,onPlaceholderLoad,...props}:Omit<ImgHTMLAttributes<HTMLImageElement>,'src'>&{src:string;thumbnailOf?:string;placeholderSrc?:string;liveSource?:boolean;
    onReadFailure?:(status:number|undefined,preview:boolean)=>void;
    onPlaceholderLoad?:ImgHTMLAttributes<HTMLImageElement>['onLoad']}) {
  const local=/^(?:blob:|data:)/.test(src),scope=computerStorageKey('image');
  const ref=useRef<HTMLImageElement>(null),[loaded,setLoaded]=useState<{path:string;scope:string;url:string;placeholder?:boolean}|null>(null);
  const failedRead=useRef(onReadFailure);failedRead.current=onReadFailure;
  const failure=useRef(onError);failure.current=onError;
  useEffect(()=>{
    if(local)return;
    // The cache coalesces readers. Unmount only detaches this reader;
    // authorization owns cancellation of their shared network request.
    const owner=ref.current?.ownerDocument??document,view=owner.defaultView;
    const access=getAccessSignal();
    let cancelled=false,objectUrl:string|undefined,started=false,retriable=false;
    const revoke=()=>{cancelled=true;if(objectUrl){URL.revokeObjectURL(objectUrl);objectUrl=undefined;}setLoaded(null);};
    access.addEventListener('abort',revoke,{once:true});
    const full=thumbnailOf?documentReadCache.peek<Blob>(thumbnailOf):undefined;
    const preview=liveSource?undefined:full??documentReadCache.peek<Blob>(src)??uploadedImagePreviews.get(scope,access,thumbnailOf??src)
      ??(placeholderSrc?documentReadCache.peek<Blob>(placeholderSrc):undefined);
    if(preview){objectUrl=URL.createObjectURL(preview);setLoaded({path:src,scope,url:objectUrl,placeholder:!!placeholderSrc});}
    const load=()=>{
      if(started||cancelled)return;started=true;retriable=false;
      if(full)return;
      const read=(liveSource?apiImage(src,access):documentReadCache.read(src,()=>apiImage(src,access))).catch(error=>{
        // Older hosts can reject the optional thumbnail query. Read the same authorized source.
        if(thumbnailOf&&[400,415,422].includes(error?.status))return documentReadCache.read(thumbnailOf,()=>apiImage(thumbnailOf,access));
        throw error;
      });
      void read.then(blob=>{
        if(cancelled)return;if(objectUrl)URL.revokeObjectURL(objectUrl);objectUrl=URL.createObjectURL(blob);setLoaded({path:src,scope,url:objectUrl});
      }).catch((error:unknown)=>{
        if(cancelled)return;
        const status=(error as {status?:number}|null)?.status;
        retriable=!status||status===408||status===429||status>=500;
        if(failedRead.current)failedRead.current(status,!!preview);
        else if(!preview||placeholderSrc)failure.current?.({currentTarget:ref.current,target:ref.current} as never);
      });
    };
    let observer:IntersectionObserver|undefined;
    if(props.loading==='lazy'&&typeof IntersectionObserver!=='undefined'&&ref.current){
      observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){observer?.disconnect();load();}},{rootMargin:'800px'});observer.observe(ref.current);
    }else load();
    const retry=()=>{if(retriable&&documentSurfaceVisible(owner)&&navigator.onLine!==false){started=false;load();}};
    const unwatch=watchDocumentSurface(owner,visible=>{if(visible)retry();});
    view?.addEventListener('online',retry);
    return()=>{cancelled=true;access.removeEventListener('abort',revoke);observer?.disconnect();unwatch();view?.removeEventListener('online',retry);if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[src,scope,local,props.loading,thumbnailOf,placeholderSrc,liveSource]);
  useEffect(()=>{
    if(local||liveSource||!ref.current)return;
    const element=ref.current,owner=element.ownerDocument;let visible=false,release:(()=>void)|undefined;
    const update=()=>{if(visible&&!owner.hidden){release??=documentReadCache.retainUsage(src);}else{release?.();release=undefined;}};
    const observer=new IntersectionObserver(entries=>{visible=entries.some(entry=>entry.isIntersecting);update();});observer.observe(element);owner.addEventListener('visibilitychange',update);
    return()=>{observer.disconnect();owner.removeEventListener('visibilitychange',update);release?.();};
  },[src,scope,local,liveSource]);
  const url=local?src:loaded?.path===src&&loaded.scope===scope?loaded.url:undefined;
  return <img {...props} ref={ref} src={url} style={{...props.style,...(!url?{visibility:'hidden' as const}:{})}} onLoad={loaded?.placeholder&&onPlaceholderLoad?onPlaceholderLoad:props.onLoad} onError={onError}/>;
}
