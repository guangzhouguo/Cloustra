import {expect,it} from 'vitest';
import {filterTools,toolDocuments} from '../src/client/application-center/catalog';
import {isApplicationId,initialHomeSurface} from '../src/client/application-routing';
import type {UwDocument} from '../src/shared/uw-documents';
it('honors explicit workflow links while remembering the center only for an unspecified home',()=>{
 const storage={getItem:()=> 'applications',setItem:()=>{}};
 expect(initialHomeSurface('',storage)).toBe('applications');expect(initialHomeSurface('?home=1',storage)).toBe('workflow');expect(initialHomeSurface('?home=1&applications=1',storage)).toBe('applications');
});
it('searches real tool capabilities without adding tools to the Agent application protocol',()=>{
 expect(filterTools('ONLYOFFICE')).toEqual([]);
 expect(filterTools('Python').map(tool=>tool.id)).toEqual(['script']);
 expect(filterTools('PhotoCraft').map(tool=>tool.id)).toEqual(['paint']);
 expect(filterTools('Excel').map(tool=>tool.id)).toEqual(['excel']);
 for(const id of ['word','excel','script','pdf','files'])expect(isApplicationId(id)).toBe(false);
});
it('filters session documents by actual file capability, keeping Word-derived PDFs out of the PDF app',()=>{
 const doc=(id:string,change:Partial<UwDocument>)=>({id,threadId:'owner',name:id,kind:'file',pageCount:0,revision:0,sourcePath:'',downloadUrl:'',...change}) as UwDocument;
 const docs=[doc('word',{name:'report.docx',kind:'pdf',originalKind:'docx'}),doc('legacy-word',{name:'旧版提纲.doc',kind:'pdf',originalKind:'doc'}),doc('unconverted-word',{name:'上传附件.DOC'}),doc('excel',{name:'预算.xlsx',kind:'pdf',originalKind:'xlsx'}),doc('unconverted-excel',{name:'附件.XLSX'}),doc('legacy-excel',{name:'旧表.xls'}),doc('pdf',{name:'paper.pdf',kind:'pdf'}),doc('py',{name:'analysis.py',textKind:'txt'}),doc('binary',{name:'archive.zip'})];
 expect(toolDocuments('word',docs).map(doc=>doc.id)).toEqual(['word','legacy-word','unconverted-word']);
 expect(toolDocuments('excel',docs).map(doc=>doc.id)).toEqual(['excel','unconverted-excel']);
 expect(toolDocuments('pdf',docs).map(doc=>doc.id)).toEqual(['pdf']);
 expect(toolDocuments('script',docs).map(doc=>doc.id)).toEqual(['py']);
});

it('chooses a registered view without losing the XLSX owner or duplicating its editing session',async()=>{
 const {applicationRegistry,openRegisteredDocument}=await import('../src/client/application-center/catalog');
 const {createToolWindowStore}=await import('../src/client/tool-window-state');
 const document={id:'book',threadId:'original',kind:'pdf',originalKind:'xlsx',nativeEditing:false,name:'budget.xlsx',pageCount:1} as UwDocument;
 const owner={threadId:'original',computerBase:'',sessionTitle:'Original'};
 const store=createToolWindowStore();
 expect(applicationRegistry.openers(document,new Set()).map(choice=>choice.id)).toEqual(['excel/document','pdf/pages']);
 expect(openRegisteredDocument({document,owner,store,openerId:'pdf/pages'})).toBe(true);
 expect(openRegisteredDocument({document,owner,store,openerId:'excel/document'})).toBe(true);
 expect(store.getSnapshot()).toHaveLength(1);
 expect(store.getSnapshot()[0].request).toMatchObject({kind:'document',owner,source:{documentId:'book'},view:'office'});
 expect(openRegisteredDocument({document,store,owner:{...owner,threadId:'wrong'}})).toBe(false);
 expect(openRegisteredDocument({document,store,owner,openerId:'word/document'})).toBe(false);
});

it('rejects executable fields, unsupported adapters, and conflicting format declarations in portable packages',async()=>{
 const {parseApplicationPluginPackage,comparePackageVersions}=await import('../src/shared/application-plugin-package');
 const {bundledOnlyOffice}=await import('../src/client/application-center/installed-packages');
 for(const invalid of [
   {...bundledOnlyOffice,entry:'https://example.test/plugin.js'},
   {...bundledOnlyOffice,adapter:'shell'},
   {...bundledOnlyOffice,version:'1.0-beta'},
   {...bundledOnlyOffice,openWith:{...bundledOnlyOffice.openWith,formats:['docx','docx']}},
 ])expect(()=>parseApplicationPluginPackage(invalid)).toThrow();
 expect(comparePackageVersions('1.10.0','1.9.2')).toBeGreaterThan(0);
});
