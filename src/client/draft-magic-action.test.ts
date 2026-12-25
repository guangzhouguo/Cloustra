import {afterEach,expect,it,vi} from 'vitest';
import * as actions from './ComposerMagicFiles';
import {setToken} from './api';
import {CodexDrafts} from './codex-sync';
import type {UwDocument} from '../shared/uw-documents';

const doc:UwDocument={id:'doc',threadId:'thread',name:'photo.png',kind:'image',pageCount:1,revision:0,sourcePath:'/private/photo.png',downloadUrl:'/api/uw/codex/sessions/thread/documents/doc/download?revision=0'};
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();setToken('');});
it.each(['image','file'] as const)('adds a previewed %s to M while preserving its original draft and normal send payload',async(kind)=>{
 const action=(actions as typeof actions&{addDraftAttachmentToMagicSpace:(threadId:string,source:{url:string}|{document:UwDocument})=>Promise<UwDocument>}).addDraftAttachmentToMagicSpace;
 expect(action).toBeTypeOf('function');
 const drafts=new CodexDrafts();drafts.edit('thread','请查看');
 if(kind==='image'){drafts.beginImageUpload('thread',{id:'local',name:'photo.png',previewUrl:'blob:photo'});drafts.completeImageUpload('thread','local',{id:'image',name:'photo.png',mimeType:'image/png',size:10,url:'/api/attachments/image'});}
 else{drafts.beginFileUpload('thread',{id:'local',name:'photo.png'});drafts.completeFileUpload('thread','local',doc);}
 const before=drafts.get('thread'),requests:Array<{url:string;body:unknown}>=[],events:string[]=[];
 const browser=new EventTarget();browser.addEventListener('butler-magic-space-changed',event=>events.push(event.type));vi.stubGlobal('window',browser);
 vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{requests.push({url,body:JSON.parse(String(init.body))});return Response.json(kind==='image'?doc:{items:[doc]});});setToken('fixture-token');
 await action('thread',kind==='image'?{url:'/api/attachments/image'}:{document:doc});
 expect(requests).toEqual([{url:kind==='image'?'/api/uw/codex/sessions/thread/documents/open':'/api/uw/codex/sessions/thread/documents/doc/membership?pages=true',body:kind==='image'?{url:'/api/attachments/image'}:{member:true}}]);
 expect(events).toEqual(['butler-magic-space-changed']);
 expect(drafts.get('thread')).toBe(before);expect(before.pending).toBe(false);expect(before.text).toBe('请查看');
 const submission=drafts.begin('thread','send');expect(submission.threadId).toBe('thread');
 if(kind==='image')expect(submission.attachmentIds).toEqual(['image']);else expect(submission.text).toContain('[photo.png](</private/photo.png>)');
});
