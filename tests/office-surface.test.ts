import {afterEach,expect,it,vi} from 'vitest';
import {APP_SURFACE_CHANGE,appIsForeground,registerToolSurface,setAppSurfaceActive} from '../src/client/app-surface-visibility';
import {relayOfficeNavigation} from '../src/client/town/office-navigation';
import type {AppWorkspaceSession} from '../src/shared/agent-workspace';
const id='11111111-1111-4111-8111-111111111111';
afterEach(()=>{setAppSurfaceActive(true);vi.unstubAllGlobals();});
it('pauses an embedded surface while preserving a separately visible tool display',()=>{
 const win=new EventTarget(),doc=Object.assign(new EventTarget(),{hidden:false});vi.stubGlobal('window',win);vi.stubGlobal('document',doc);const notify=vi.fn();win.addEventListener(APP_SURFACE_CHANGE,notify);
 expect(appIsForeground()).toBe(true);setAppSurfaceActive(false);expect(appIsForeground()).toBe(false);expect(notify).toHaveBeenCalledTimes(1);
 const popup={closed:false,document:Object.assign(new EventTarget(),{hidden:false})};const display=registerToolSurface(win as Window,popup as Window);expect(appIsForeground()).toBe(true);
 popup.document.hidden=true;expect(appIsForeground()).toBe(false);display.dispose();setAppSurfaceActive(true);expect(appIsForeground()).toBe(true);
});
it('routes only supported navigation for the owning session and computer',()=>{
 const dispatch=vi.fn();vi.stubGlobal('window',{location:{pathname:'/computers/'+id},dispatchEvent:dispatch});const session={id,nativeThreadId:'22222222-2222-4222-8222-222222222222'} as AppWorkspaceSession;
 relayOfficeNavigation({kind:'butler:open-chatgpt-browser',detail:{computer:'/computers/'+id,sessionId:session.nativeThreadId}},session);expect(dispatch).toHaveBeenCalledTimes(1);
 relayOfficeNavigation({kind:'butler:open-chatgpt-browser',detail:{computer:'',sessionId:id}},session);
 relayOfficeNavigation({kind:'butler:open-chatgpt-browser',detail:{computer:'/computers/'+id,sessionId:'another'}},session);
 relayOfficeNavigation({kind:'arbitrary-event',detail:{}},session);relayOfficeNavigation({kind:'butler-paint-open',detail:{computer:'/computers/'+id,document:{name:'image.png'}}},session);expect(dispatch).toHaveBeenCalledTimes(1);
});
