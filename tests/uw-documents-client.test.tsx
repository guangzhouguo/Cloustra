import { describe,expect,it,vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { UwDocument,UwDocumentEdit } from '../src/shared/uw-documents';
import { DocumentDrawing,DocumentEdits,DocumentNumberDraft,PendingDocumentSends,documentMutationFailure,documentAssetUrl,documentDeliveryState,documentPoint,documentRect,documentTextPlacement,moveDocumentRect,saveDocumentDraft,validateDocument,validateDocumentPage,validateDocumentPageSizes,watchDocumentPages,documentSaveProblem } from '../src/client/uw-document-client';
import type { CodexDelivery } from '../src/shared/codex-sync';
import { DocumentToolButtons,EditOverlay } from '../src/client/UwDocumentEditor';
import { ApiResponseError,ApiTransportError,setToken,uploadUwDocument } from '../src/client/api';

const doc:UwDocument={id:'doc-a',threadId:'thread-a',name:'原稿.pdf',kind:'pdf',pageCount:4,revision:0,sourcePath:'/tmp/original.pdf',downloadUrl:'/api/uw/codex/sessions/thread-a/documents/doc-a/download?revision=0'};
const replacement:UwDocumentEdit={page:1,type:'replaceText',blockId:'b',text:'修改正文',rect:{x:.1,y:.2,width:.5,height:.1},fontSize:14};
describe('UW document editor',()=>{
  it('keeps read-only preview pages isolated from saved document assets',()=>{
    const url='/api/uw/codex/sessions/thread-a/documents/previews/doc-a/pages/4/image?revision=0';
    const page={page:4,width:600,height:800,imageUrl:url,blocks:[]};
    expect(documentAssetUrl(url,doc,true)).toBe(url);
    expect(documentAssetUrl(url,doc)).toBeNull();
    expect(documentAssetUrl(doc.downloadUrl,doc,true)).toBeNull();
    expect(validateDocumentPage(page,doc,4,true)).toBe(page);
    expect(()=>validateDocumentPage(page,doc,4)).toThrow();
    expect(()=>validateDocumentPage({...page,imageUrl:url.replace('thread-a','thread-b')},doc,4,true)).toThrow();
  });
  it('rejects cross-session documents and unscoped asset URLs',()=>{
    expect(validateDocument(doc,'thread-a')).toBe(doc);
    expect(()=>validateDocument(doc,'thread-b')).toThrow();
    expect(()=>validateDocument(doc,'thread-a','wrong')).toThrow();
    expect(documentAssetUrl(doc.downloadUrl,doc)).toBe(doc.downloadUrl);
    for(const url of ['https://evil.test/a','file:///tmp/a','/api/uw/codex/sessions/thread-b/documents/doc-a/download?revision=0','/api/uw/codex/sessions/thread-a/documents/doc-a/../../secret','/api/uw/codex/sessions/thread-a/documents/doc-a/download?revision=1'])expect(documentAssetUrl(url,doc)).toBeNull();
  });
  it('keeps original-text edits undoable and retries a lost save with the same request',()=>{
    const edits=new DocumentEdits(doc);edits.add(replacement);const first=edits.saveRequest('request-a');
    expect(edits.saveRequest('other').requestId).toBe(first.requestId);
    edits.add({...replacement,text:'再次修改'});expect(edits.items).toHaveLength(1);expect(edits.items[0].text).toBe('再次修改');
    edits.undo();expect(edits.items).toEqual([replacement]);expect(edits.saveRequest('new').requestId).toBe('request-a');
    expect(()=>edits.saved({...doc,threadId:'thread-b',revision:1},first)).toThrow();expect(edits.items).toHaveLength(1);
    edits.saved({...doc,revision:1},first);expect(edits.items).toEqual([]);expect(edits.document.revision).toBe(1);
  });
  it('does not clear newer edits or accept an unchanged revision after save',()=>{
    const edits=new DocumentEdits(doc);edits.add(replacement);const attempt=edits.saveRequest('a');
    expect(()=>edits.saved(doc,attempt)).toThrow();
    edits.add({page:2,type:'text',text:'后续批注',rect:{x:0,y:0,width:.2,height:.1}});
    expect(()=>edits.saved({...doc,revision:1},attempt)).toThrow();expect(edits.items).toHaveLength(2);
  });
  it('normalizes touch coordinates and allows moving text inside page bounds',()=>{
    expect(documentPoint(50,400,{left:100,top:100,width:200,height:300})).toEqual({x:0,y:1});
    expect(documentRect({x:.8,y:.8},{x:.2,y:.3})).toEqual({x:.2,y:.3,width:.6,height:.5});
    expect(validateDocumentPage({page:1,width:600,height:800,imageUrl:'/api/uw/codex/sessions/thread-a/documents/doc-a/pages/1/image?revision=0',blocks:[]},doc,1).page).toBe(1);
    expect(()=>validateDocumentPage({page:2,width:600,height:800,imageUrl:doc.downloadUrl,blocks:[]},doc,1)).toThrow();
  });
  it('offers only browse, freehand and highlight tools without text or rectangle editing controls',()=>{
    const html=renderToStaticMarkup(<DocumentToolButtons tool="view" disabled={false} onChange={()=>{}}/>);
    for(const label of ['浏览','自由画笔','高亮'])expect(html).toContain(label);
    for(const label of ['编辑原文','加字','画框','文字内容','字号','位置与尺寸'])expect(html).not.toContain(label);
    expect(html.match(/<button/g)).toHaveLength(3);
  });
  it('covers the original text position when moving it and allows deleting an original block',()=>{
    const page={page:1,width:600,height:800,imageUrl:'',blocks:[{id:'b',rect:{x:.1,y:.2,width:.5,height:.1},text:'原文',fontSize:14}]};
    const html=renderToStaticMarkup(<EditOverlay edit={{...replacement,rect:{x:.3,y:.6,width:.5,height:.1}}} page={page}/>);
    expect(html).toContain('class="uw-document-original-mask" style="left:10%;top:20%');
    expect(html).toContain('class="uw-document-text-overlay" style="left:30%;top:60%');
    expect(renderToStaticMarkup(<EditOverlay edit={{...replacement,text:''}} page={page}/>)).toContain('uw-document-original-mask');
  });
  it('ends a durable file handoff without calling it native acceptance until actually confirmed',()=>{
    const receipt={id:'durable-receipt',threadId:'thread-a',requestId:'request-a',status:'queued',queueId:null} as CodexDelivery;
    expect(documentDeliveryState(receipt,'thread-a','request-a')).toBe('submitted');
    expect(documentDeliveryState({...receipt,queueId:'native-queue'},'thread-a','request-a')).toBe('queued');
    expect(documentDeliveryState({...receipt,status:'running'},'thread-a','request-a')).toBe('accepted');
    expect(documentDeliveryState({...receipt,status:'submitting'},'thread-a','request-a')).toBe('submitted');
    expect(documentDeliveryState({...receipt,status:'delivery_unknown'},'thread-a','request-a')).toBe('submitted');
    expect(documentDeliveryState({...receipt,status:'failed'},'thread-a','request-a')).toBe('failed');
    expect(documentDeliveryState({...receipt,status:'failed',turnId:'native-turn-a'},'thread-a','request-a')).toBe('accepted');
    expect(documentDeliveryState({...receipt,status:'interrupted',turnId:'native-turn-a'},'thread-a','request-a')).toBe('accepted');
    for(const turnId of ['','   ','bad\nturn'])expect(documentDeliveryState({...receipt,status:'failed',turnId},'thread-a','request-a')).toBe('failed');
    expect(()=>documentDeliveryState({...receipt,id:''},'thread-a','request-a')).toThrow();
    expect(()=>documentDeliveryState(receipt,'thread-b','request-a')).toThrow();
    expect(()=>documentDeliveryState(receipt,'thread-a','request-b')).toThrow();
  });
  it('uploads a phone file with missing MIME using its supported extension and same scoped request',async()=>{
    const fetch=vi.fn().mockResolvedValue(new Response(JSON.stringify(doc),{status:200,headers:{'Content-Type':'application/json'}}));vi.stubGlobal('fetch',fetch);setToken('test-token');
    try{const file=new File(['%PDF-1.7'],'原稿.PDF',{type:''});await expect(uploadUwDocument('thread-a',file)).resolves.toEqual(doc);
      expect(fetch).toHaveBeenCalledWith('/api/uw/codex/sessions/thread-a/documents/upload',expect.objectContaining({method:'POST',body:expect.any(Blob),credentials:'same-origin',headers:expect.objectContaining({'Content-Type':'application/pdf','X-File-Name':encodeURIComponent('原稿.PDF')})}));
      expect(await (fetch.mock.calls[0][1].body as Blob).text()).toBe('%PDF-1.7');
      fetch.mockResolvedValueOnce(Response.json({...doc,kind:'file',name:'archive.zip',pageCount:0}));
      await expect(uploadUwDocument('thread-a',new File(['zip bytes'],'archive.zip'))).resolves.toMatchObject({kind:'file',pageCount:0});
      expect(fetch.mock.calls[1][1].headers['Content-Type']).toBe('application/octet-stream');
      expect(fetch).toHaveBeenCalledTimes(2);
      fetch.mockResolvedValueOnce(Response.json({...doc,kind:'file',textKind:'txt',name:'empty.txt',pageCount:0}));
      await expect(uploadUwDocument('thread-a',new File([],'empty.txt'))).resolves.toMatchObject({textKind:'txt'});
      expect(fetch.mock.calls[2][1].body.size).toBe(0);
      await expect(uploadUwDocument('thread-a',new File([],'empty.bin'))).rejects.toThrow('50 MB');
    }finally{setToken('');vi.unstubAllGlobals();}
  });
  it('unlocks a definitive server rejection but preserves uncertainty after a lost or server-error reply',()=>{
    for(const status of [400,401,403,404,409,413,422,429])expect(documentMutationFailure(new ApiResponseError('拒绝',status))).toBe('rejected');
    for(const error of [new ApiTransportError('断网'),new ApiResponseError('超时',408),new ApiResponseError('网关',502),new ApiResponseError('异常',500),new Error('结果不匹配')])expect(documentMutationFailure(error)).toBe('uncertain');
    expect(documentMutationFailure(new ApiResponseError('连接后来不可用',409),true)).toBe('uncertain');
  });
  it('restores the exact pending request after a full page reload and removes only confirmed or rejected sends',()=>{
    const values=new Map<string,string>();const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};
    const key='11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222:3';
    const pending={requestId:'33333333-3333-4333-8333-333333333333',revision:3,note:'按修改继续',focusPage:2};
    const original=new PendingDocumentSends(()=>storage);original.set(key,pending);
    const reload=new PendingDocumentSends(()=>storage);expect(reload.get(key)).toEqual(pending);expect(values.size).toBe(1);
    reload.set(key,{...pending,handedOff:true});
    expect(new PendingDocumentSends(()=>storage).get(key)).toEqual({...pending,handedOff:true});
    expect(reload.get(key.replace(':3',':4'))).toBeUndefined();reload.delete(key);
    expect(new PendingDocumentSends(()=>storage).get(key)).toBeUndefined();expect(values.size).toBe(0);
    original.set(key,pending);const storedKey=[...values.keys()][0];values.set(storedKey,JSON.stringify({...pending,revision:7}));
    expect(new PendingDocumentSends(()=>storage).get(key)).toBeUndefined();
  });
  it('keeps empty and partial numeric drafts unchanged until blur or Apply validation',()=>{
    const draft=new DocumentNumberDraft(replacement);
    draft.set('fontSize','');expect(draft.values.fontSize).toBe('');expect(()=>draft.apply(replacement)).toThrow('字号');
    draft.set('fontSize','2');expect(draft.values.fontSize).toBe('2');expect(()=>draft.apply(replacement)).toThrow('字号');
    draft.set('fontSize','24');draft.set('x','35');draft.set('y','20');draft.set('width','55');draft.set('height','10');
    expect(draft.apply(replacement)).toMatchObject({fontSize:24,rect:{x:.35,y:.2,width:.55,height:.1}});
    draft.set('width','');expect(draft.values.width).toBe('');draft.set('width','5');expect(draft.values.width).toBe('5');draft.set('width','55');
    expect(draft.apply(replacement).rect?.width).toBe(.55);
    draft.set('x','90');expect(()=>draft.apply(replacement)).toThrow('范围');expect(draft.values.x).toBe('90');
  });
  it('limits serialized UTF-8 edit payloads before sending and preserves Undo after an oversized draft',()=>{
    const edits=new DocumentEdits(doc);
    for(let i=0;i<13;i++)edits.add({...replacement,type:'text',text:'字'.repeat(12000),blockId:undefined});
    const request=edits.saveRequest('request-a');expect(JSON.stringify(request).length).toBeLessThan(450*1024);
    expect(documentSaveProblem(request)).toContain('批次');expect(edits.items).toHaveLength(13);
    edits.undo();expect(documentSaveProblem(edits.saveRequest('request-b'))).toBeNull();
    const ink={...replacement,type:'ink' as const,points:Array.from({length:2000},(_,i)=>({x:i/1999,y:i/1999}))};
    expect(documentSaveProblem({requestId:'id',revision:0,edits:Array(20).fill(ink)})).toContain('批次');
  });
  it('explicitly saves a draft only after acknowledgment and retries the same save ID',async()=>{
    const draft=new DocumentEdits(doc);draft.add(replacement);let acceptedSaveId='';
    const save=vi.fn().mockImplementation(async(_document,request)=>{acceptedSaveId||=request.requestId;if(save.mock.calls.length===1)throw new ApiTransportError('丢失保存回复');return {...doc,revision:1};});
    await expect(saveDocumentDraft(draft,save,()=> 'save-a')).rejects.toThrow('丢失保存');expect(draft.items).toHaveLength(1);expect(draft.dirty).toBe(true);
    await saveDocumentDraft(draft,save,()=> 'save-new');
    expect(save.mock.calls[1][1].requestId).toBe(acceptedSaveId);expect(draft.document.revision).toBe(1);expect(draft.dirty).toBe(false);
    await saveDocumentDraft(draft,save);expect(save).toHaveBeenCalledTimes(2);
  });
  it('re-edits an added text layer without duplicating it and Undo restores its old position',()=>{
    const draft=new DocumentEdits(doc),text={...replacement,type:'text' as const,blockId:undefined};draft.add(text);
    draft.replace(0,{...text,text:'第二次修改',rect:moveDocumentRect(text.rect!,.3,.2)});
    expect(draft.items).toHaveLength(1);expect(draft.items[0]).toMatchObject({text:'第二次修改',rect:{x:.4,y:.4,width:.5,height:.1}});
    draft.undo();expect(draft.items).toEqual([text]);
    expect(moveDocumentRect(text.rect!,-2,2)).toEqual({x:0,y:.9,width:.5,height:.1});
    expect(()=>draft.replace(99,text)).toThrow();
  });
  it('does not accept a save reply belonging to another chat or upload an oversized draft',async()=>{
    const draft=new DocumentEdits(doc),save=vi.fn().mockResolvedValue({...doc,threadId:'another-chat',revision:1});
    draft.add(replacement);await expect(saveDocumentDraft(draft,save)).rejects.toThrow('会话不匹配');
    expect(draft.items).toEqual([replacement]);
    for(let i=0;i<13;i++)draft.add({...replacement,type:'text',text:'字'.repeat(12000),blockId:undefined});
    await expect(saveDocumentDraft(draft,save)).rejects.toThrow('批次');expect(save).toHaveBeenCalledTimes(1);
  });
  it('updates placement fields after dragging while preserving the separately typed font size',()=>{
    const draft=new DocumentNumberDraft(replacement);draft.set('fontSize','24');
    draft.move(moveDocumentRect(replacement.rect!,.2,-.1));
    expect(draft.values).toMatchObject({x:'30',y:'10',width:'50',height:'10',fontSize:'24'});
    expect(draft.apply(replacement)).toMatchObject({fontSize:24,rect:{x:.3,y:.1,width:.5,height:.1}});
  });
  it('previews and saves a translucent borderless highlight while retaining old rectangle compatibility',()=>{
    const page={page:1,width:600,height:800,imageUrl:'',blocks:[]},highlight={page:1,type:'highlight' as const,rect:{x:.1,y:.2,width:.4,height:.1},color:'#ffe066'};
    const html=renderToStaticMarkup(<EditOverlay edit={highlight} page={page}/>);
    expect(html).toContain('uw-document-highlight');expect(html).toContain('background-color:#ffe066');expect(html).toContain('opacity:0.32');expect(html).not.toContain('border');
    const edits=new DocumentEdits(doc);edits.add(highlight);expect(edits.saveRequest('highlight-a').edits).toEqual([{...highlight,id:expect.any(String)}]);edits.undo();expect(edits.items).toEqual([]);
    expect(renderToStaticMarkup(<EditOverlay edit={{...highlight,type:'rect'}} page={page}/>)).toContain('uw-document-rect');
  });
  it('includes pointerup endpoints and keeps the captured color and page throughout a stroke',()=>{
    const drawing=new DocumentDrawing();drawing.begin(1,2,'ink','#d24d43',{x:.1,y:.2});
    expect(drawing.finish(2,{x:.8,y:.9},2)).toBeNull();
    expect(drawing.finish(1,{x:.8,y:.9},2)).toEqual({page:2,type:'ink',color:'#d24d43',points:[{x:.1,y:.2},{x:.8,y:.9}]});
    drawing.begin(3,4,'highlight','#ffe066',{x:.8,y:.7});
    expect(drawing.move(3,{x:.2,y:.3})).toMatchObject({page:4,type:'highlight',rect:{x:.2,y:.3,width:.6,height:.4}});
    expect(drawing.finish(3,{x:.1,y:.2},4)).toMatchObject({page:4,type:'highlight',color:'#ffe066',rect:{x:.1,y:.2,width:.7,height:.5}});
  });
  it('discards cancelled or cross-page strokes and reserves the last bounded ink point for pointerup',()=>{
    const drawing=new DocumentDrawing();drawing.begin(1,1,'ink','#d24d43',{x:0,y:0});drawing.move(1,{x:.5,y:.5});drawing.cancel();expect(drawing.finish(1,{x:1,y:1},1)).toBeNull();
    drawing.begin(2,1,'highlight','#ffe066',{x:.1,y:.1});expect(drawing.finish(2,{x:.9,y:.9},2)).toBeNull();
    drawing.begin(3,2,'ink','#d24d43',{x:0,y:0});for(let i=0;i<2500;i++)drawing.move(3,{x:i/3000,y:i/3000});
    const stroke=drawing.finish(3,{x:1,y:1},2)!;expect(stroke.points).toHaveLength(2000);expect(stroke.points?.at(-1)).toEqual({x:1,y:1});
  });
  it('preserves mixed portrait and landscape page sizes and rejects missing or reordered page placeholders',()=>{
    const pages=[{page:1,width:600,height:800},{page:2,width:900,height:600}],twoPageDoc={...doc,pageCount:2};
    expect(validateDocumentPageSizes({pages},twoPageDoc)).toEqual(pages);
    for(const value of [{pages:[pages[0]]},{pages:[pages[1],pages[0]]},{pages:[pages[0],{...pages[1],height:0}]}])expect(()=>validateDocumentPageSizes(value,twoPageDoc)).toThrow();
  });
  it('observes placeholders without loading all pages and releases the observer on close',()=>{
    const nodes=Array.from({length:200},(_,i)=>({dataset:{documentPage:String(i+1)}})),root={querySelectorAll:()=>nodes},onNear=vi.fn();
    let callback:(entries:Array<{target:unknown;isIntersecting:boolean}>)=>void=()=>{};
    const observe=vi.fn(),disconnect=vi.fn();
    class Observer {constructor(handler:typeof callback){callback=handler;}observe=observe;disconnect=disconnect;}
    vi.stubGlobal('IntersectionObserver',Observer);
    try{const cleanup=watchDocumentPages(root as unknown as HTMLElement,onNear);expect(observe).toHaveBeenCalledTimes(200);expect(onNear).not.toHaveBeenCalled();
      callback([{target:nodes[0],isIntersecting:true},{target:nodes[199],isIntersecting:false}]);expect(onNear).toHaveBeenCalledWith([{page:1,near:true},{page:200,near:false}]);
      cleanup();expect(disconnect).toHaveBeenCalledOnce();
    }finally{vi.unstubAllGlobals();}
  });
  it('fits a default text line on small and very wide images even when tapped at the bottom-right edge',()=>{
    for(const [width,height] of [[200,100],[2000,200],[2000,20],[20,2000]]){
      const layout=documentTextPlacement({width,height},'image',{x:1,y:1});expect(layout).not.toBeNull();
      const {rect,fontSize}=layout!;
      expect(fontSize).toBeGreaterThanOrEqual(4);expect(rect.height*height).toBeGreaterThanOrEqual(fontSize*2-1e-8);
      expect(rect.width*width).toBeGreaterThanOrEqual(fontSize*3-1e-8);
      expect(rect.x).toBeGreaterThanOrEqual(0);expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x+rect.width).toBeCloseTo(1);expect(rect.y+rect.height).toBeCloseTo(1);
    }
    expect(documentTextPlacement({width:2000,height:20},'image',{x:0,y:0})?.fontSize).toBe(10);
    expect(documentTextPlacement({width:600,height:800},'pdf',{x:.2,y:.2})).toMatchObject({fontSize:16,rect:{x:.2,y:.2,width:.35,height:.12}});
    expect(documentTextPlacement({width:2000,height:3},'image',{x:0,y:0})).toBeNull();
  });
});
