import {beforeEach,expect,it,vi} from 'vitest';
import type {UwDocument} from '../src/shared/uw-documents';
import {validateDocumentHistory,restoreDocumentVersion} from '../src/client/document-history-client';
import {DocumentEdits} from '../src/client/uw-document-client';
vi.mock('../src/client/api',async importOriginal=>({...await importOriginal<object>(),apiPost:vi.fn()}));
import {apiPost} from '../src/client/api';
const id='11111111-1111-4111-8111-111111111111',version='22222222-2222-4222-8222-222222222222',target='33333333-3333-4333-8333-333333333333';
const doc={id,threadId:id,name:'source.png',sourcePath:'/source.png',downloadUrl:'/download',kind:'image',revision:6,pageCount:1,historyCapability:{limit:5,writeSource:true},historyVersionId:version,documentFormat:'ink-v1',ink:{version:1,objects:[]}} as UwDocument;
const history={limit:5 as const,currentVersionId:version,versions:[{versionId:version,sequence:6,createdAt:new Date().toISOString(),cause:'codex' as const,documentId:id,revision:6,name:doc.name,kind:'image' as const,pageCount:1},{versionId:target,sequence:5,createdAt:new Date().toISOString(),cause:'manual' as const,documentId:id,revision:5,name:doc.name,kind:'image' as const,pageCount:1}]};
beforeEach(()=>vi.clearAllMocks());
it('accepts only a bounded, ordered, unique history with a current head',()=>{
 expect(validateDocumentHistory(history)).toEqual(history);
 for(const invalid of [{...history,limit:6},{...history,currentVersionId:target},{...history,versions:[...history.versions,...history.versions]},{...history,versions:[{...history.versions[0],sequence:-1}]}])expect(()=>validateDocumentHistory(invalid)).toThrow();
});
it('sends a source-authorized restore against the exact head using the supplied request identity',async()=>{
 const next={...doc,revision:7,historyVersionId:target};vi.mocked(apiPost).mockResolvedValue(next);
 expect(await restoreDocumentVersion(doc,history,target,id)).toEqual(next);expect(apiPost).toHaveBeenCalledWith(expect.stringContaining('/history/restore'),{requestId:id,expectedVersionId:version,targetVersionId:target,writeSource:true});
});
it('includes source capability and history head only in managed saves',()=>{
 const draft=new DocumentEdits(doc);draft.add({page:1,type:'rect',rect:{x:.1,y:.1,width:.2,height:.2}});expect(draft.saveRequest(id)).toMatchObject({writeSource:true,expectedVersionId:version});
 const legacy=new DocumentEdits({...doc,historyCapability:undefined,historyVersionId:undefined});legacy.add({page:1,type:'rect',rect:{x:.1,y:.1,width:.2,height:.2}});expect(legacy.saveRequest(id)).not.toHaveProperty('writeSource');
});
it('does not substitute cached version zero when the retained-version endpoint says it was evicted',async()=>{
 const {readHistoryVersion}=await import('../src/client/document-history-client');const {apiGet}=await import('../src/client/api');
 const spy=vi.spyOn(await import('../src/client/api'),'apiGet').mockRejectedValue(Object.assign(new Error('此版本已淘汰'),{status:410}));
 await expect(readHistoryVersion(doc,target)).rejects.toThrow('此版本已淘汰');expect(spy).toHaveBeenCalledWith(expect.stringContaining(`/history/${target}`));spy.mockRestore();
});
