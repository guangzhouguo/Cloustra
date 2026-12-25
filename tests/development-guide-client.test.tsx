import {afterEach,expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import type {ReactNode} from 'react';

vi.mock('../src/client/MobileAccess',()=>({MobileAccessGate:({children}:{children:ReactNode})=>children,useMobileAccess:()=>({mode:'local'})}));
vi.mock('../src/client/CloudSession',()=>({CloudSessionProvider:({children}:{children:ReactNode})=>children,useCloudSession:()=>({enabled:false})}));
vi.mock('../src/client/hooks',()=>({useService:()=>({data:{applications:[]},online:true,connected:true})}));
vi.mock('../src/client/ButlerWorkspace',()=>({ButlerWorkspace:()=> <span>butler-host</span>}));
vi.mock('../src/client/ApplicationWorkspace',()=>({ApplicationWorkspace:({app}:{app:string})=><span>{app}-host</span>}));
vi.mock('../src/client/PaintWorkspace',()=>({PaintWorkspace:()=> <span>paint-host</span>}));
vi.mock('../src/client/WorkflowHome',()=>({WorkflowHome:()=> <span>workflow-host</span>}));
vi.mock('../src/client/DirectConnection',()=>({DirectConnection:()=>null,useDirectConnection:()=>({state:'unavailable'})}));
vi.mock('../src/client/Computers',()=>({ComputerPicker:()=>null}));
// The project surface is attached to a DOM host after mount in the browser.
vi.mock('react-dom',async importOriginal=>({...await importOriginal<typeof import('react-dom')>(),createPortal:(children:ReactNode)=>children}));

import {App} from '../src/client/App';
import {ApplicationSwitchContext,MobileApplicationSwitcher} from '../src/client/MobileApplicationSwitcher';

afterEach(()=>vi.unstubAllGlobals());

it.each(['','butler','codex','zcode','paint'])('keeps the development guide outside project and session content for application %s',app=>{
 const location={search:app?`?app=${app}&workspaceSession=fixture-session`:'?home=1',pathname:'/'};
 vi.stubGlobal('location',location);
 vi.stubGlobal('history',{state:null});
 vi.stubGlobal('document',{createElement:()=>({})});
 vi.stubGlobal('window',{location,localStorage:{getItem:()=> '1'}});
 const html=renderToStaticMarkup(<App/>);
 const rail=html.match(/<nav class="application-rail"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
 expect(rail).toBeDefined();
 expect(rail!.match(/aria-label="开发规则"/g)).toHaveLength(1);
 const link=rail!.match(/<a[^>]+aria-label="开发规则"[^>]*>/)?.[0];
 expect(link).toContain('target="_blank"');
 expect(html.indexOf('aria-label="开发规则"')).toBeLessThan(html.indexOf('class="workspace-body'));
});

it('offers the same guide in the existing shared mobile navigation menu',()=>{
 const html=renderToStaticMarkup(<ApplicationSwitchContext.Provider value={{applications:[],selected:'codex',choose:()=>{}}}><MobileApplicationSwitcher/></ApplicationSwitchContext.Provider>);
 const menu=html.slice(html.indexOf('class="mobile-connection-status"'));
 expect(menu).toContain('aria-label="开发规则"');
 expect(menu).toContain('title="开发规则"');
 expect(html.match(/aria-label="开发规则"/g)).toHaveLength(1);
});
