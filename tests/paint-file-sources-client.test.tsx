import {renderToStaticMarkup} from 'react-dom/server';
import {afterEach,expect,it,vi} from 'vitest';
import * as picker from '../src/client/PaintFiles';
import {PaintLibrary} from '../src/client/paint-library';
import {setToken} from '../src/client/api';
import type {UwDocument} from '../src/shared/uw-documents';
import type {PaintLibraryEntry} from '../src/shared/paint';

const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222',id='33333333-3333-4333-8333-333333333333';
const doc:UwDocument={id,threadId:thread,name:'会话图片.png',kind:'image',pageCount:1,revision:2,sourcePath:'/private/session.png',downloadUrl:`/api/uw/codex/sessions/${thread}/documents/${id}/download?revision=2`};
const entry:PaintLibraryEntry={id,name:'电脑图片.png',source:{paintId:id},revision:'a'.repeat(64),updatedAt:'2026-10-13T00:00:00Z',downloadUrl:`/api/paint/library/${id}/file`,format:'png',size:100,width:100,height:100,syncsOriginal:true,sourcePath:'/fixture/Pictures/电脑图片.png'};
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();setToken('');});
const action=()=>{const open=(picker as typeof picker&{openPaintSelection:(...args:any[])=>Promise<void>}).openPaintSelection;expect(open).toBeTypeOf('function');return open;};
const options=(overrides:Record<string,unknown>={})=>({canOpen:true,regionMode:true,signal:new AbortController().signal,library:{file:vi.fn()},onOpen:vi.fn(()=>true),onRegion:vi.fn(),onClose:vi.fn(),...overrides});
it('offers PS M, computer, device and session M independently while keeping device works available',()=>{
 const html=renderToStaticMarkup(<picker.PaintFiles canOpen library={new PaintLibrary()} onOpen={()=>true} onRegion={()=>{}} onDevice={()=>{}} onClose={()=>{}}/>);
 for(const label of ['M 空间','电脑文件','当前设备','会话 M','此设备作品'])expect(html).toContain(label);
 expect(html).not.toContain('选择 M 空间所属会话');expect(html).not.toContain('<select');
});
it('opens another session image as a native ROI source without importing it into PS or sending a message',async()=>{
 const open=action(),handlers=options(),fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
 await open({kind:'session',threadId:thread,document:doc},handlers);
 expect(handlers.onRegion).toHaveBeenCalledExactlyOnceWith({threadId:thread,documentId:id,revision:2});expect(handlers.onOpen).not.toHaveBeenCalled();expect(handlers.onClose).toHaveBeenCalledOnce();expect(fetcher).not.toHaveBeenCalled();
});
it('downloads a session PSD through its original document route and preserves source identity in the open callback',async()=>{
 const open=action(),handlers=options(),requests:Array<{path:string;method:string}>=[];
 vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{requests.push({path,method:init.method??'GET'});return new Response(new Uint8Array([56,66,80,83]),{headers:{'Content-Type':'application/octet-stream'}});});
 await open({kind:'session',threadId:thread,document:{...doc,name:'图层.psd',kind:'file',pageCount:0}},handlers);
 expect(requests).toEqual([{path:`/api/uw/codex/sessions/${thread}/documents/${id}/original/download`,method:'GET'}]);
 const [file,source]=handlers.onOpen.mock.calls[0] as unknown as [File,unknown];expect(file.name).toBe('图层.psd');expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([56,66,80,83]));
 expect(source).toEqual({threadId:thread,documentId:id,revision:2});expect(handlers.onRegion).not.toHaveBeenCalled();
});
it('rejects a stale foreign-session document before opening or downloading it',async()=>{
 const open=action(),handlers=options(),fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
 await expect(open({kind:'session',threadId:other,document:doc},handlers)).rejects.toThrow();
 expect(fetcher).not.toHaveBeenCalled();expect(handlers.onOpen).not.toHaveBeenCalled();expect(handlers.onRegion).not.toHaveBeenCalled();
});
it('registers a computer file in PS once before opening its stable master source',async()=>{
 const open=action(),handlers=options(),requests:Array<{path:string;body:unknown}>=[];setToken('fixture-token');
 vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{requests.push({path,body:JSON.parse(String(init.body))});return Response.json(entry);});
 await open({kind:'computer',path:entry.sourcePath},handlers);
 expect(requests).toEqual([{path:'/api/paint/library/open',body:{path:'/fixture/Pictures/电脑图片.png'}}]);
 expect(handlers.onRegion).toHaveBeenCalledExactlyOnceWith({paintId:id});expect(handlers.onClose).toHaveBeenCalledOnce();
});
it('reuses an existing PS master without registering another file',async()=>{
 const open=action(),handlers=options(),fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
 await open({kind:'space',entry},handlers);expect(handlers.onRegion).toHaveBeenCalledExactlyOnceWith({paintId:id});expect(fetcher).not.toHaveBeenCalled();
});
it('reopens a device work with its stable local id and never uploads it automatically',async()=>{
 const open=action(),file=new File(['fixture'],'本地作品.psd'),onLocalOpen=vi.fn(()=>true),handlers=options({library:{file:async(id:string)=>{expect(id).toBe('local-work');return file;}},onLocalOpen}),fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
 await open({kind:'device',id:'local-work'},handlers);
 expect(onLocalOpen).toHaveBeenCalledExactlyOnceWith(file,'local-work');expect(handlers.onOpen).not.toHaveBeenCalled();expect(handlers.onRegion).not.toHaveBeenCalled();expect(handlers.onClose).toHaveBeenCalledOnce();expect(fetcher).not.toHaveBeenCalled();
});
it('keeps the device open fallback usable without changing its storage origin',async()=>{
 const open=action(),file=new File(['fixture'],'本地作品.psd'),handlers=options({library:{file:async()=>file}}),fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
 await open({kind:'device',id:'local-work'},handlers);expect(handlers.onOpen).toHaveBeenCalledExactlyOnceWith(file);expect(fetcher).not.toHaveBeenCalled();
});
it('does not change sources while an active ROI forbids opening another file',async()=>{
 const open=action(),handlers=options({canOpen:false}),fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
 for(const selection of [{kind:'computer',path:entry.sourcePath},{kind:'space',entry},{kind:'session',threadId:thread,document:doc},{kind:'device',id:'local'}])await open(selection,handlers);
 expect(fetcher).not.toHaveBeenCalled();expect(handlers.library.file).not.toHaveBeenCalled();expect(handlers.onOpen).not.toHaveBeenCalled();expect(handlers.onRegion).not.toHaveBeenCalled();expect(handlers.onClose).not.toHaveBeenCalled();
});
it('opens a large computer PSD through its host project, without fetching the original bytes',async()=>{
 setToken('fixture-token');
 const handlers=options(),requests:Array<{path:string;body:unknown}>=[];
 vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{requests.push({path,body:JSON.parse(String(init.body))});return Response.json({...entry,name:'Large.psb',layered:true,size:2.2e9});});
 await action()({kind:'computer',path:'/fixture/Pictures/Large.psb'},handlers);
 expect(requests).toEqual([{path:'/api/paint/library/open',body:{path:'/fixture/Pictures/Large.psb',layered:true}}]);
 expect(handlers.onRegion).toHaveBeenCalledExactlyOnceWith({paintId:id});expect(handlers.onOpen).not.toHaveBeenCalled();
});
