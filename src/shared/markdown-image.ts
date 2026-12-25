/** Markdown may name an image below its source directory. A URL is never a host path. */
export function markdownImagePath(reference:string):string|undefined {
 let path:string;
 try { path=decodeURIComponent(reference); } catch { return; }
 if(!path||path.length>2048||/[\\:#?\x00-\x1f\x7f]/u.test(path)||!/\.(?:png|jpe?g|gif|webp)$/i.test(path))return;
 const parts=path.split('/').filter(part=>part!=='.');
 if(parts.some(part=>!part||part.startsWith('.')))return;
 return parts.join('/');
}
