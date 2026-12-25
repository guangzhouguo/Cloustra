import {readClipboardImages} from './image-clipboard';
import {isComposerImage} from './codex-sync';
import {workspaceSessionDrafts} from './workspace-session-drafts';

// Browsers generally accept one clipboard item. Supply a real PNG and plain
// text to other apps. The matching workspace can also recover the originals,
// including extra files, without copying server URLs, paths or upload IDs.
export function copiedDraft(html:string){
 if(!html.includes('cloustra-draft-'))return;
 const clip=workspaceSessionDrafts().clipboard.current;
 return clip&&html.includes('id="cloustra-draft-'+clip.key+'"')?clip:undefined;
}

export function readDraftImages(clipboard:Clipboard|undefined){
 const matching=workspaceSessionDrafts().clipboard.current;
 return readClipboardImages(clipboard,matching?html=>copiedDraft(html)?.files.filter(isComposerImage):undefined);
}

export async function png(file:Blob){
 if(file.type==='image/png')return file;
 const url=URL.createObjectURL(file);
 try{
  const image=new Image();
  image.src=url;
  await image.decode();
  if(image.naturalWidth*image.naturalHeight>32_000_000)throw Error('图片过大');
  const canvas=document.createElement('canvas');
  canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
  canvas.getContext('2d')!.drawImage(image,0,0);
  return await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(),'image/png'));
 }finally{URL.revokeObjectURL(url);}
}

export async function copyDraft(files:File[],text:string,clipboard:Clipboard|undefined,eventData?:DataTransfer){
 const slot=workspaceSessionDrafts().clipboard;
 const key=crypto.randomUUID();
 const image=files.find(isComposerImage);
 const plain=text||(!image?files.map(file=>file.name).join('\n'):'');
 const span=document.createElement('span');
 span.id='cloustra-draft-'+key;
 span.textContent=plain||image!.name;
 const html=span.outerHTML;
 if(clipboard?.write&&typeof ClipboardItem!=='undefined'){
  const data:Record<string,Blob|Promise<Blob>>={};
  // Start write synchronously within the gesture, including on WebKit.
  if(image)data['image/png']=png(image);
  data['text/html']=new Blob([html],{type:'text/html'});
  if(plain)data['text/plain']=new Blob([plain],{type:'text/plain'});
  await clipboard.write([new ClipboardItem(data)]);
 }else if(eventData){
  eventData.setData('text/html',html);
  if(plain)eventData.setData('text/plain',plain);
 }else throw Error('当前浏览器不支持复制附件');
 slot.current={key,files,text};
}
