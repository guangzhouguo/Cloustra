import {uiText} from './language';
import {libraryImageFormat,libraryTextKind,LIBRARY_IMAGE_LIMIT,LIBRARY_TEXT_LIMIT,type LibraryEntry,type LibraryPage} from '../shared/host-library';
import {LIBRARY_WORKSPACE_ID} from '../shared/office-workspace';
import type {UwDocument} from '../shared/uw-documents';
import {apiGet} from './api';
import {documentBase,validateDocument} from './uw-document-client';

export const LIBRARY_ORIGINAL_SAVED='cloustra-library-original-saved';
type EditorKind='office'|'image'|'text';
export function originalEditor(entry:LibraryEntry,page:LibraryPage|null,disabled:Set<string>):{kind?:EditorKind;reason?:string}{
 if(entry.kind!=='file'||entry.trashedAt)return {};
 const kind=/\.(docx|xlsx)$/i.test(entry.name)?'office':libraryTextKind(entry.name)?'text':libraryImageFormat(entry.name)?'image':undefined;
 if(!kind)return {};
 const limit=kind==='text'?LIBRARY_TEXT_LIMIT:kind==='image'?LIBRARY_IMAGE_LIMIT:50*1024*1024;
 if(entry.size>limit)return {reason:uiText('超过原件编辑上限（{0}），可下载后处理。',kind==='text'?limit/1024+' KiB':limit/1024/1024+' MiB')};
 if(!(kind==='office'?page?.libraryOfficeEditing:kind==='image'?page?.libraryImageEditing:page?.libraryTextEditing))return {reason:'当前主机尚不支持直接编辑这种原件，请更新主机工作台和后台。'};
 if((kind==='image'&&disabled.has('paint'))||(kind==='text'&&disabled.has('script')))return {reason:'对应编辑器已卸载，可在「管理应用」重新安装。'};
 return {kind};
}

export async function readLibraryOriginal(id:string,signal:AbortSignal,revision?:number){
 const path=documentBase(LIBRARY_WORKSPACE_ID,id)+(revision===undefined?'':'?revision='+revision);
 const doc=validateDocument(await apiGet<UwDocument>(path,signal,45000),LIBRARY_WORKSPACE_ID,id);
 const supported=doc.originalKind==='docx'||doc.originalKind==='xlsx'||
  (doc.kind==='image'&&!!libraryImageFormat(doc.name))||
  (doc.kind==='file'&&doc.textEditing===true&&!!doc.textKind&&doc.textKind===libraryTextKind(doc.name));
 if(!supported||(revision!==undefined&&doc.revision!==revision))throw Error('文件格式或版本已改变，请刷新文件库后重新打开。');
 return doc;
}
