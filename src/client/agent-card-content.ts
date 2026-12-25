import {uiText} from './language';
import type {AgentTask,AgentTaskEvidence,AgentTaskListItem} from '../shared/agent-task';

export type CardTask=AgentTask|AgentTaskListItem;
export type TaskCardPreview=
 | {kind:'image';src:string;label:string}
 | {kind:'document';name:string;title:string;excerpt:string;format:string}
 | {kind:'text';excerpt:string};

/** Cover text is plain text. A task's Markdown/HTML never becomes executable card markup. */
export function cardPlainText(value:string){
 return value.slice(0,60000).replace(/```[\s\S]*?(?:```|$)/g,' ').replace(/!\[[^\]]*\]\([^)]*\)/g,' ')
  .replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/<[^>]*>/g,' ').replace(/data:image\/[^\s)]+/g,' ')
  .replace(/^[\s#>*-]+/gm,'').replace(/[*_`~]/g,'').replace(/[ \t]+/g,' ').trim();
}

export function taskCardCopy(objective:string){
 const plain=cardPlainText(objective),lines=plain.split(/\n+/).filter(Boolean);
 const first=lines[0]??uiText('未命名任务');
 // Keep a named first line or a short heading before a colon; leave the original
 // objective intact in task details. Typography follows content, never random index.
 const colon=first.search(/[：:]/),split=colon>=4&&colon<=32&&!/^https?:/i.test(first);
 const title=split?first.slice(0,colon):first;
 const excerpt=[...(split?[first.slice(colon+1)]:[]),...lines.slice(1)].join(' ').trim();
 return {title,excerpt,emphasis:title.length<=28?'headline':title.length>58?'compact':'standard'} as const;
}

/** Only self-contained raster bytes already saved with the task may auto-load.
 * No remote URLs, file paths, SVG, HTML or tracking pixels from a Markdown link. */
export function savedRaster(value:string):string|null{
 const match=/data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})(?=[\s)"']|$)/i.exec(value.slice(0,800000));
 if(!match||match[2].length>700000||match[2].length%4!==0)return null;
 let bytes:string;try{bytes=atob(match[2].slice(0,32));}catch{return null;}
 const type=match[1].toLowerCase();
 const valid=type==='png'?bytes.startsWith('\x89PNG\r\n\x1a\n'):type==='jpeg'?bytes.startsWith('\xff\xd8\xff'):type==='gif'?/^GIF8[79]a/.test(bytes):bytes.startsWith('RIFF')&&bytes.slice(8,12)==='WEBP';
 return valid?`data:image/${type};base64,${match[2]}`:null;
}

export function taskCardPreview(task:Pick<AgentTask,'result'|'objective'>,evidence?:Pick<AgentTaskEvidence,'files'>):TaskCardPreview|null{
 const documents=evidence?.files.filter(f=>f.after!==null&&/\.(md|markdown|txt|csv)$/i.test(f.path))??[];
 for(const value of [task.result??'',...documents.map(f=>f.after??''),task.objective]){
  const src=savedRaster(value);if(src)return {kind:'image',src,label:'任务中保存的图片'};
 }
 const file=documents[0];
 if(file){const name=file.path.split('/').at(-1)??file.path,copy=taskCardCopy(file.after??'');return {kind:'document',name,title:copy.title.slice(0,90),excerpt:copy.excerpt.slice(0,280),format:(name.split('.').at(-1)??'文档').toUpperCase()};}
 const excerpt=cardPlainText(task.result??'').replace(/\n+/g,' ').slice(0,200);
 return excerpt?{kind:'text',excerpt}:null;
}
