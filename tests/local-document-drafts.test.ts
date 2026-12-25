import 'fake-indexeddb/auto';
import {afterAll,expect,it,vi} from 'vitest';
import {setAccountScope} from '../src/client/computer-scope';
import {adoptLocalDraft,discardLocalDraft,draftEpoch,draftScope,listLocalDrafts,readLocalDraft,storeLocalDraft} from '../src/client/local-document-drafts';
import {installPluginPackage,installedOnlyOffice,previousPluginPackage,rollbackPluginPackage,uninstallPluginPackage,bundledOnlyOffice} from '../src/client/application-center/installed-packages';
import type {UwDocument} from '../src/shared/uw-documents';
vi.stubGlobal('navigator',{locks:{request:async(_key:string,action:()=>unknown)=>action()}});
const session=new Map(),storage=new Map();vi.stubGlobal('sessionStorage',{getItem:(k:string)=>session.get(k)??null,setItem:(k:string,v:string)=>session.set(k,v)});vi.stubGlobal('localStorage',{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v)});vi.stubGlobal('window',Object.assign(new EventTarget(),{location:{pathname:'/'}}));
afterAll(()=>{setAccountScope(null);vi.unstubAllGlobals();});
const doc={id:'draft-document',threadId:'draft-owner',name:'draft.txt',revision:3,kind:'file',textKind:'txt'} as UwDocument;
it('persists a recoverable draft scoped to its account and host, and blocks late writes after discard',async()=>{
 await storeLocalDraft(doc,{kind:'text',text:'未保存正文'});expect((await readLocalDraft(doc))?.payload).toEqual({kind:'text',text:'未保存正文'});const epoch=draftEpoch(doc),scope=draftScope();
 setAccountScope('11111111-1111-4111-8111-111111111111');expect(await listLocalDrafts()).toEqual([]);await storeLocalDraft(doc,{kind:'text',text:'过期账号'},epoch,scope);expect(await listLocalDrafts()).toEqual([]);setAccountScope(null);
 await discardLocalDraft(doc);await storeLocalDraft(doc,{kind:'text',text:'过期写入'},epoch,scope);expect(await readLocalDraft(doc)).toBeNull();
});
it('retains binary Word data and requires explicit adoption before removing another tab draft',async()=>{
 const bytes=new Uint8Array([80,75,3,4]);await storeLocalDraft(doc,{kind:'word',bytes});const draft=(await readLocalDraft(doc))!;expect(draft.payload).toEqual({kind:'word',bytes});adoptLocalDraft(doc,draft.key);await discardLocalDraft(doc);expect(await readLocalDraft(doc)).toBeNull();await expect(discardLocalDraft(doc,'foreign-key')).rejects.toThrow('不属于');
});
it('atomically records app package updates and rolls back the expected version only',async()=>{
 expect(installedOnlyOffice()).toEqual(bundledOnlyOffice);const next={...bundledOnlyOffice,version:'99.0.0'};await installPluginPackage(JSON.stringify(next));expect(installedOnlyOffice()?.version).toBe('99.0.0');expect(previousPluginPackage()?.version).toBe(bundledOnlyOffice.version);
 await rollbackPluginPackage(next,bundledOnlyOffice);expect(installedOnlyOffice()).toEqual(bundledOnlyOffice);await expect(rollbackPluginPackage(next,bundledOnlyOffice)).rejects.toThrow('已变化');await uninstallPluginPackage(bundledOnlyOffice);expect(installedOnlyOffice()).toBeNull();expect(previousPluginPackage()).toEqual(bundledOnlyOffice);
});

it('enforces the draft cap atomically without evicting any unsaved records',async()=>{
 setAccountScope('22222222-2222-4222-8222-222222222222');
 try{const docs=Array.from({length:31},(_,i)=>({...doc,id:'capacity-'+i})),results=await Promise.allSettled(docs.map(d=>storeLocalDraft(d,{kind:'text',text:'保留'})));expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(30);expect(results.filter(r=>r.status==='rejected')).toHaveLength(1);expect(await listLocalDrafts()).toHaveLength(30);expect((await readLocalDraft(docs[0]))?.payload).toEqual({kind:'text',text:'保留'});await Promise.all(docs.map(d=>discardLocalDraft(d)));}finally{setAccountScope(null);}
});
