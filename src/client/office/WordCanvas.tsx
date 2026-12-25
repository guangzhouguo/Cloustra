import {memo,useEffect,useState} from 'react';
import {DocxEditor,useZoom} from '@docx-editor.dev/react';
import type {Editor,DocumentChange} from '@docx-editor.dev/core';
import {packagedFonts} from '@docx-editor.dev/fonts';
import {en,zhCN} from '@docx-editor.dev/i18n';
import {useInterfaceLanguage} from '../language';
import {cachedOfficeFont} from './font-cache';
export const fitZoom={type:'fit' as const,fit:'pageWidth' as const,minZoom:.25,maxZoom:1};
const fonts=packagedFonts({fetcher:cachedOfficeFont});
const menu={preset:false,children:<><DocxEditor.Menu.Format/><DocxEditor.Menu.Insert/></>};
const navigation={defaultOpen:false};
function ZoomObserver({onChange}:{onChange:(value:string)=>void}){
  const {zoom,isFit}=useZoom();
  useEffect(()=>onChange(isFit?'fit':String(zoom)),[zoom,isFit,onChange]);return null;
}
interface Props {
  document:{bytes:Uint8Array;title:string};theme:'light'|'dark';locked:boolean;
  onReady:(editor:Editor)=>void;onChange:(change:DocumentChange)=>void;
  onSave:()=>void;onFontError:()=>void;onZoom:(value:string)=>void;
}
/** Page/zoom counters and host dirty badges must not reconcile the editor on input. */
export const WordCanvas=memo(function WordCanvas(props:Props){
  const language=useInterfaceLanguage();
  // Choose the initial zoom once. Resizing the pane or opening the keyboard must
  // not undo a reader's later zoom selection.
  const [initialZoom]=useState(()=>window.matchMedia('(max-width:600px)').matches
    ? {zoom:1,zoomMode:{type:'fixed' as const}} : {zoomMode:fitZoom});
  const [compact,setCompact]=useState(()=>window.matchMedia('(max-width:799px), (max-width:1024px) and (pointer:coarse)').matches);
  useEffect(()=>{const media=window.matchMedia('(max-width:799px), (max-width:1024px) and (pointer:coarse)');const change=()=>setCompact(media.matches);media.addEventListener('change',change);return()=>media.removeEventListener('change',change);},[]);
  return <DocxEditor document={props.document.bytes} title={props.document.title} fonts={fonts} mode={props.locked?'view':'edit'} i18n={language==='en'?en:zhCN} locale={language} colorMode={props.theme} menu={menu} rulers={!compact} navigation={compact?false:navigation} contextMenu onSave={props.onSave} {...initialZoom} onReady={props.onReady} onChange={props.onChange} onFontError={props.onFontError}><ZoomObserver onChange={props.onZoom}/></DocxEditor>;
});
