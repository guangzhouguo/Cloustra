import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {clearAccess,getAccessSignal,linkUploadedImagePreview,prepareCodexInputs,setToken,uploadCodexImage} from '../src/client/api';
import {computerStorageKey} from '../src/client/computer-scope';
import {documentReadCache} from '../src/client/document-read-cache';
import {uploadedImagePreviews} from '../src/client/uploaded-image-previews';
const id='11111111-1111-4111-8111-111111111111',prepared='22222222-2222-4222-8222-222222222222';
const path=`/api/attachments/${id}`,next=`/api/attachments/${prepared}`;
const body={requestId:'33333333-3333-4333-8333-333333333333',messageRequestId:'44444444-4444-4444-8444-444444444444',imageIds:[id],documentIds:[]};
beforeEach(()=>setToken('synthetic-preview'));
afterEach(()=>{clearAccess();vi.restoreAllMocks();vi.unstubAllGlobals();});
it('retains uploaded bytes only after acknowledgement and clears them on access revocation',async()=>{
 let finish!:(value:Response)=>void;
 vi.stubGlobal('fetch',async(url:string)=>url==='/api/upload-transfers'?Response.json({error:'legacy'},{status:404}):new Promise<Response>(resolve=>finish=resolve));
 const file=new File(['local image'],'photo.png',{type:'image/png'}),scope=computerStorageKey('image'),access=getAccessSignal(),upload=uploadCodexImage(file);
 await expect.poll(()=>!!finish).toBe(true);expect(uploadedImagePreviews.get(scope,access,path)).toBeUndefined();
 finish(Response.json({id,url:path,name:file.name,size:file.size,mimeType:file.type}));await upload;
 expect(uploadedImagePreviews.get(scope,access,path)).toBe(file);
 expect(documentReadCache.peek(path)).toBeUndefined(); // Original bytes cannot masquerade as a converted host image.
 clearAccess();expect(uploadedImagePreviews.get(scope,access,path)).toBeUndefined();
});
it.each(['matching','wrong request','wrong message','wrong count'])('links prepared image fallback only for matching input identities: %s',async(kind)=>{
 const scope=computerStorageKey('image'),access=getAccessSignal(),blob=new Blob(['local'],{type:'image/png'});
 uploadedImagePreviews.remember(scope,access,path,blob);
 vi.stubGlobal('fetch',async()=>Response.json({requestId:kind==='wrong request'?id:body.requestId,messageRequestId:kind==='wrong message'?id:body.messageRequestId,attachmentIds:kind==='wrong count'?[prepared,id]:[prepared],files:[]}));
 await prepareCodexInputs('thread',body,true);
 expect(uploadedImagePreviews.get(scope,access,next)).toBe(kind==='matching'?blob:undefined);
});
it.each(['','?quality=thumbnail'])('prefers the cached converted image during native history handoff (query: %s)',async query=>{
 const scope=computerStorageKey('image'),access=getAccessSignal(),original=new Blob(['original'],{type:'image/png'}),converted=new Blob(['converted'],{type:'image/png'});
 uploadedImagePreviews.remember(scope,access,path,original);await documentReadCache.read(path+query,async()=>converted);
 linkUploadedImagePreview(path,'/api/session-images/native');
 expect(uploadedImagePreviews.get(scope,access,'/api/session-images/native')).toBe(converted);
 expect(documentReadCache.peek('/api/session-images/native')).toBeUndefined();
});
