import {uiText} from './language';
import {useState} from 'react';
import {Icon} from './icons';
import {isPairedRoomAccess} from './computer-scope';
import './file-source-address.css';

export function FileSourceAddress({path,menuItem=false}:{path:string;menuItem?:boolean}){
 const [receipt,setReceipt]=useState<{path:string;ok:boolean}>();
 if(isPairedRoomAccess())return null;
 const copied=receipt?.path===path?receipt.ok:undefined;
 async function copy(button:HTMLButtonElement){
  const doc=button.ownerDocument;
  const clipboard=doc.defaultView?.navigator.clipboard;
  try{
   if(!clipboard?.writeText)throw Error();
   await clipboard.writeText(path);
   setReceipt({path,ok:true});
  }catch{
   // Keep the address selected for manual copying when the WebView disallows writes.
   const value=button.closest('.file-source-address')?.querySelector('bdi');
   const selection=doc.getSelection();
   if(!value||!selection)return setReceipt({path,ok:false});
   const range=doc.createRange();
   range.selectNodeContents(value);
   selection.removeAllRanges();selection.addRange(range);
   let ok=false;
   try{ok=doc.execCommand('copy');}catch{/* The selection is still usable. */}
   if(ok)selection.removeAllRanges();
   setReceipt({path,ok});
  }
 }
 return <div className="file-source-address">
  <div><strong>{uiText('源文件地址')}</strong>{path&&<button type="button" role={menuItem?'menuitem':undefined} onClick={e=>void copy(e.currentTarget)}>
   <Icon name="copy" size={14}/><span aria-live="polite">{copied?uiText('已复制'):uiText('复制地址')}</span>
  </button>}</div>
  <bdi dir="ltr">{path||uiText('没有可用的源文件地址')}</bdi>
  {copied===false&&<small role="status">{uiText('请手动复制选中的地址')}</small>}
 </div>;
}
