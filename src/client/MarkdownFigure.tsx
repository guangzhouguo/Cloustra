import {uiText} from './language';
import {createContext,useContext,useState} from 'react';
import {markdownImagePath} from '../shared/markdown-image';
import {CachedImage} from './CachedImage';

export const MarkdownFigureScope=createContext('');
export function markdownFigureUrl(base:string,ref:string){
 return base&&markdownImagePath(ref)?`${base}&ref=${encodeURIComponent(ref)}`:'';
}
export function MarkdownFigure({src,alt,onLoad}:{src:string;alt:string;onLoad?:()=>void}){
 const [failed,setFailed]=useState('');
 if(!src)return <span className="text-file-image">{uiText('[图片：')}{alt||uiText('图片')}]</span>;
 return <><CachedImage liveSource src={src} alt={alt} className="markdown-file-figure" loading="lazy" onLoad={()=>{setFailed('');onLoad?.();}} onError={()=>{setFailed(src);onLoad?.();}}/>
  {failed===src&&<span className="text-file-image">{uiText('配图未能读取 · ')}{new URLSearchParams(src.split('?')[1]).get('ref')?.split('/').at(-1)}</span>}</>;

}
export function MarkdownPreviewFigure({src,alt}:{src?:string;alt?:string}){
 return <MarkdownFigure src={markdownFigureUrl(useContext(MarkdownFigureScope),src??'')} alt={alt??''}/>;
}
