const imagePath=(path:string)=>/^\/api\/(?:attachments\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|session-images\/[A-Za-z0-9_-]+)$/i.test(path);
/** Temporary display fallback only. These bytes never replace the authoritative
 * read cache: the host may have converted or edited the uploaded picture. */
export class UploadedImagePreviews {
 private buckets=new WeakMap<AbortSignal,Map<string,Blob>>();
 constructor(private maxBytes=64*1024*1024,private maxEntries=64){}
 get(scope:string,access:AbortSignal,path:string):Blob|undefined {
  if(access.aborted||!imagePath(path))return;
  const entries=this.buckets.get(access),key=scope+':'+path,value=entries?.get(key);
  if(value){entries!.delete(key);entries!.set(key,value);}return value;
 }
 remember(scope:string,access:AbortSignal,path:string,blob:Blob):void {
  if(access.aborted||!imagePath(path)||!/^image\/(?:png|jpeg|gif|webp|bmp|avif)$/i.test(blob.type)||!blob.size||blob.size>this.maxBytes)return;
  let entries=this.buckets.get(access);
  if(!entries){entries=new Map();this.buckets.set(access,entries);access.addEventListener('abort',()=>entries!.clear(),{once:true});}
  const key=scope+':'+path;entries.delete(key);entries.set(key,blob);
  const bytes=()=>[...new Set(entries!.values())].reduce((sum,value)=>sum+value.size,0);
  while(entries.size>this.maxEntries||bytes()>this.maxBytes)entries.delete(entries.keys().next().value!);
 }
 link(scope:string,access:AbortSignal,from:string,to:string):void {
  const value=this.get(scope,access,from);if(value)this.remember(scope,access,to,value);
 }
}
export const uploadedImagePreviews=new UploadedImagePreviews();
