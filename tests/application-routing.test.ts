import {expect,it,vi} from 'vitest';
import {readOfficeView,updateMarketLocation,updateHomeSurfaceLocation,updateTownSessionLocation} from '../src/client/application-routing';
import {rememberWorkspaceSelection} from '../src/client/app-workspace-client';
import {marketFrom,type MarketPage} from '../src/client/personal/market-page';
import {readTownPosition,rememberTownPosition,initialWorkspaceRoute,initialApplication,initialHome,initialHomeSurface,rememberHomeSurface,rememberApplication,rememberHome} from '../src/client/application-routing';
function storage(){const values=new Map<string,string>();return {getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}};}
it('round-trips all seven personal links and keeps navigation scoped to the current computer',()=>{
 const location=new URL('https://example.test/computers/11111111-1111-4111-8111-111111111111/?applications=1&preview=1#saved');
 const history={
  state:{retained:true} as Record<string,unknown>,
  replaceState(state:Record<string,unknown>,_:string,url:string|URL){this.state=state;location.href=new URL(url,location).href;},
  pushState:vi.fn(function(this:any,state:Record<string,unknown>,title:string,url:URL){this.replaceState(state,title,url);}),
  back:vi.fn(),
 };
 vi.stubGlobal('window',{location,history});
 try{
  for(const page of ['ledger','reminders','claims','yearbook','itinerary','douyin','collections'] satisfies MarketPage[]){
   updateMarketLocation(page);
   expect(marketFrom(location.searchParams)).toBe(page);
   expect(location.searchParams.get(page==='itinerary'?'trip':page)).toBe('1');
   updateMarketLocation('catalog');
   expect(history.back).toHaveBeenCalledOnce();
   history.back.mockClear();
   updateHomeSurfaceLocation('applications');
  }
  expect(history.pushState).toHaveBeenCalledTimes(7);
  location.searchParams.set('trip','1');
  updateMarketLocation('catalog');
  expect(history.back).not.toHaveBeenCalled();
  expect(location.searchParams.has('trip')).toBe(false);
  updateMarketLocation('ledger');
  updateHomeSurfaceLocation('town');
  expect(location.search).toBe('?preview=1&home=1&town=1');
  expect(location.hash).toBe('#saved');
  expect(location.pathname).toBe('/computers/11111111-1111-4111-8111-111111111111/');
  expect(history.state).toEqual({retained:true});
 }finally{vi.unstubAllGlobals();}
});
it('defaults new users to town and keeps explicit application and inbox links ahead of memory',()=>{
 const data=storage();expect(initialHome('',data)).toBe(true);expect(initialHomeSurface('',data)).toBe('town');rememberHome(data);
 for(const app of ['codex','butler','paint','zcode']){expect(initialHome('?home=1&app='+app,data)).toBe(false);expect(initialApplication('?home=1&app='+app,data)).toBe(app);}
 expect(initialHome('?inbox=1',data)).toBe(false);expect(initialHome('?home=1',data)).toBe(true);expect(initialHome('?home=0',data)).toBe(false);
});
it('preserves an explicitly chosen workflow home after changing the fresh-entry default',()=>{
 const data=storage();rememberHomeSurface('workflow',data);expect(initialHomeSurface('',data)).toBe('workflow');
});
it('remembers home and application choices without confusing a different computer or unavailable storage',()=>{
 const data=storage();rememberApplication('codex',data);expect(initialHome('',data)).toBe(false);expect(initialApplication('',data)).toBe('codex');
 rememberHome(data);expect(initialHome('',data)).toBe(true);
 expect(initialHome('',{getItem:()=>{throw Error('denied');}})).toBe(true);
 expect(()=>rememberHome({getItem:()=>null,setItem:()=>{throw Error('denied');}})).not.toThrow();
});
it('opens the dedicated Multi Agent surface from links, saved selection, and existing plan connections',()=>{
 const data=storage();rememberApplication('codex',data);
 expect(initialHome('?multiAgent=1',data)).toBe(true);
 expect(initialHomeSurface('?home=1&multiAgent=1',data)).toBe('multi-agent');
 expect(initialHome('?app=butler&planConnect=existing-connection',data)).toBe(true);
 expect(initialHomeSurface('?app=butler&planConnect=existing-connection',data)).toBe('multi-agent');
 rememberHome(data);rememberHomeSurface('multi-agent',data);
 expect(initialHome('',data)).toBe(true);expect(initialHomeSurface('',data)).toBe('multi-agent');
 expect(initialHome('?app=codex',data)).toBe(false);
 expect(initialHomeSurface('?home=1',data)).toBe('workflow');
 expect(initialHomeSurface('?applications=1',data)).toBe('applications');
 expect(initialHomeSurface('?codexServer=1',data)).toBe('codex-server');
});

it('restores a desktop workspace while keeping intentional destinations ahead of memory',()=>{
 const data=storage();rememberApplication('codex',data);rememberHomeSurface('workflow',data);
 const route=(query:string)=>initialWorkspaceRoute(query,'butler',data);
 expect(route('').application).toBe('codex');
 expect(route('?app=codex').application).toBe('codex');
 expect(route('?workspaceSession=abc').application).toBe('codex');
 expect(route('?inbox=1').application).toBe('codex');
 expect(route('?app=zcode&workspaceSession=abc').application).toBe('zcode');
 expect(route('?home=1')).toEqual({application:null,surface:'workflow'});
 expect(route('?applications=1')).toEqual({application:null,surface:'applications'});
 rememberHome(data);
 expect(route('')).toEqual({application:null,surface:'workflow'});
});

it('isolates town bookmarks by computer and keeps a fresh project link explicit',()=>{
 const data=storage();
 const page=new URL('https://example.test/computers/11111111-1111-4111-8111-111111111111/');
 const history={state:null as unknown,replaceState(state:unknown){this.state=state;}};
 vi.stubGlobal('window',{location:page,sessionStorage:data,localStorage:data});
 vi.stubGlobal('location',page);
 vi.stubGlobal('history',history);
 try {
  const position={place:'research',projectId:'room',sessionId:'session',desk:false,filesSession:'',overview:false};
  rememberTownPosition(position);
  page.search='?workspaceSession=session';
  expect(readTownPosition()).toEqual(position);
  page.search='?workspaceSession=other';
  expect(readTownPosition()).toBeUndefined();
  page.search='?app=codex&workspaceSession=session';
  expect(readTownPosition()).toEqual(position);
  history.state=null;
  expect(readTownPosition()).toBeUndefined();
  page.search='';
  expect(readTownPosition()).toEqual(position);
  page.pathname='/computers/22222222-2222-4222-8222-222222222222/';
  expect(readTownPosition()).toBeUndefined();
 }finally{vi.unstubAllGlobals();}
});

it('publishes the final office address and reload state once per switch, even when selection is persisted again',()=>{
 const location=new URL('https://example.test/computers/11111111-1111-4111-8111-111111111111/?preview=1&app=codex&workspaceSession=old#saved');
 const prior={cloustraWebDetail:'town',cloustraTownChild:'building',cloustraTown:{position:{place:'office'}}};
 const history={state:{...prior,cloustraMarket:'old'} as Record<string,unknown>,replaceState:vi.fn((state:Record<string,unknown>,_:string,url:string|URL)=>{
  history.state=state;location.href=new URL(url,location).href;
 })};
 vi.stubGlobal('window',{location,history,sessionStorage:storage(),localStorage:storage()});
 vi.stubGlobal('location',location);
 vi.stubGlobal('history',history);
 try{
  const id='22222222-2222-4222-8222-222222222222';
  updateTownSessionLocation(id,false);
  rememberWorkspaceSelection({id,nativeThreadId:null});
  expect(history.replaceState).toHaveBeenCalledTimes(1);
  expect(location.search).toBe('?preview=1&app=codex&workspaceSession='+id);
  expect(location.hash).toBe('#saved');
  expect(history.state).toMatchObject(prior);
  expect(history.state.cloustraMarket).toBeUndefined();
  expect(readOfficeView()).toEqual({sessionId:id,overview:false});
  updateTownSessionLocation(null,true);
  expect(history.replaceState).toHaveBeenCalledTimes(2);
  expect(location.search).toBe('?preview=1&home=1&town=1');
  expect(readOfficeView()).toEqual({sessionId:null,overview:true});
  updateTownSessionLocation(id);
  expect(history.replaceState).toHaveBeenCalledTimes(3);
  expect(readOfficeView()).toBeUndefined();
  expect(history.state).toEqual(prior);
 }finally{vi.unstubAllGlobals();}
});
