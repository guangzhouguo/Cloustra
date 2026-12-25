import {afterEach,expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {ApplicationCenter} from '../src/client/application-center/ApplicationCenter';
import {applicationRegistry,openRegisteredDocument} from '../src/client/application-center/catalog';
import {installedOnlyOffice,installPluginPackage,previousPluginPackage,rollbackPluginPackage,uninstallPluginPackage,bundledOnlyOffice} from '../src/client/application-center/installed-packages';
import {disabledApplications,setApplicationEnabled} from '../src/client/application-center/plugin-preferences';
import {createToolWindowStore} from '../src/client/tool-window-state';
import {ToolWindowsProvider} from '../src/client/ToolWindows';
import {DocumentTabs} from '../src/client/DocumentTabs';
import {setAccountScope} from '../src/client/computer-scope';
import {OFFICE_WORKSPACE_ID} from '../src/shared/office-workspace';
import type {UwDocument} from '../src/shared/uw-documents';

vi.mock('react-dom',async importOriginal=>({
 ...await importOriginal<typeof import('react-dom')>(),
 createPortal:(children:import('react').ReactNode)=>children,
}));

afterEach(()=>{setAccountScope(null);vi.unstubAllGlobals();});

const noop=()=>{};
function device(){
 const values=new Map<string,string>();
 const host=Object.assign(new EventTarget(),{location:{pathname:'/'}});
 vi.stubGlobal('window',host);
 vi.stubGlobal('localStorage',{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)});
 return {host,values};
}

it('keeps the Guo catalog with installed launchers, management and optional session entry points',()=>{
 const html=renderToStaticMarkup(<ToolWindowsProvider><ApplicationCenter ready managing={false} onManage={noop} onHome={noop} onBrowser={noop} onPaint={noop} onSetup={noop}/></ToolWindowsProvider>);
 expect(html).toContain('application-center-grid');
 expect(html).toContain('管理应用');
 expect(html).toContain('Word 文档的会话文件');
 for(const id of ['excel','word','paint','itinerary','collections','douyin','claims','ledger','reminders','yearbook']){
  expect(html).toContain('data-tool="'+id+'"');
 }
});

it('routes each personal launcher once and keeps the existing picture editor available offline',()=>{
 const launched:string[]=[];
 const actions={store:createToolWindowStore(),computerBase:'',openPersonal:(id:string)=>launched.push(id),
  openCollections:()=>launched.push('collections'),openItinerary:()=>launched.push('itinerary'),
  openDouyin:()=>launched.push('douyin'),openPaint:()=>launched.push('paint'),openBrowser:noop,showSessionFiles:noop};
 const expected=['ledger','claims','yearbook','reminders','collections','itinerary','douyin','paint'];
 for(const id of expected)applicationRegistry.get(id)!.launch(actions);
 expect(launched).toEqual(expected);
 expect(applicationRegistry.get('paint')?.worksOffline).toBe(true);
 expect(actions.store.getSnapshot()).toEqual([]);
});

it('renders a workspace and independent Word and Excel tabs without a native shell, retaining a dirty draft on return',()=>{
 vi.stubGlobal('document',{getElementById:()=>null,body:{}});
 const store=createToolWindowStore();
 const owner={threadId:OFFICE_WORKSPACE_ID,computerBase:'',sessionTitle:'文档空间'};
 const opened=['docx','xlsx'].map((format,index)=>{
  const document={id:'doc-'+index,name:'文件.'+format,threadId:owner.threadId,originalKind:format,kind:'pdf',pageCount:1} as UwDocument;
  expect(openRegisteredDocument({owner,store,document})).toBe(true);
  const entry=store.getSnapshot().at(-1)!;
  store.setDocumentTab(entry.id,document.name,index===0);
  return entry.id;
 });
 function tabs(){return renderToStaticMarkup(<DocumentTabs store={store} entries={store.getSnapshot()}/>);}
 expect(tabs()).toContain('aria-label="工作区与文档"');
 expect(tabs()).toContain('aria-label="关闭 文件.docx"');
 expect(tabs()).toContain('aria-label="关闭 文件.xlsx"');
 store.selectDocumentTab(null);
 expect(tabs()).toContain('aria-label="有未保存修改"');
 expect(store.getSnapshot().some(entry=>entry.documentTab?.active)).toBe(false);
 store.focus(opened[0]);
 expect(store.getSnapshot()[0].documentTab).toEqual({title:'文件.docx',dirty:true,active:true});
 expect(store.getSnapshot()[1].documentTab?.active).toBe(false);
});

it('isolates application removals by account and computer and retains the last valid plugin on rollback',async()=>{
 const {host}=device();
 const account=crypto.randomUUID();
 setAccountScope(account);
 await setApplicationEnabled('paint',false);
 expect(disabledApplications().has('paint')).toBe(true);
 setAccountScope(crypto.randomUUID());
 expect(disabledApplications().has('paint')).toBe(false);
 setAccountScope(account);
 host.location.pathname='/computers/'+crypto.randomUUID()+'/';
 expect(disabledApplications().has('paint')).toBe(false);
 host.location.pathname='/';
 expect(disabledApplications().has('paint')).toBe(true);
 await setApplicationEnabled('paint',true);
 expect(disabledApplications().has('paint')).toBe(false);
 const updated={...bundledOnlyOffice,version:'9.0.0'};
 await installPluginPackage(JSON.stringify(updated));
 expect(installedOnlyOffice()).toEqual(updated);
 expect(previousPluginPackage()).toEqual(bundledOnlyOffice);
 await rollbackPluginPackage(updated,bundledOnlyOffice);
 expect(installedOnlyOffice()).toEqual(bundledOnlyOffice);
 await uninstallPluginPackage(bundledOnlyOffice);
 expect(applicationRegistry.get('onlyoffice')).toBeUndefined();
 expect(applicationRegistry.get('word')).toBeDefined();
});
