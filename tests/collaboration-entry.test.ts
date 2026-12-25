import {it,expect,vi,afterEach} from 'vitest';
import {collaborationURL,assertCollaborationCapability,openCollaboration,collaborationDevices} from '../src/client/town/collaboration-client';
afterEach(()=>vi.unstubAllGlobals());
it('prepares an embedded destination without navigating the current host',async()=>{
 const id='22222222-2222-4222-8222-222222222222',mini='11111111-1111-4111-8111-111111111111';
 const location=new URL('https://cloud.test:8445/');Object.assign(location,{assign:vi.fn()});vi.stubGlobal('location',location);vi.stubGlobal('window',{location});
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({account:{id:mini},session:{id:mini},csrfToken:'c',hostId:mini,accountOrigin:'https://cloud.test',development:true,hosts:[{id:mini,name:'Mini',online:true,url:`https://cloud.test/computers/${mini}/`,developmentUrl:'https://cloud.test:8445/'},{id,name:'Air',online:true,url:`https://cloud.test/computers/${id}/`,developmentUrl:'https://cloud.test:8446/'}]}))));
 const destination=await openCollaboration(id);expect(destination).toEqual({kind:'web',url:`https://cloud.test:8446/_developer-preview/office.html?collaborationFrame=1&collaboration=${id}&parentOrigin=https%3A%2F%2Fcloud.test%3A8445`,hostId:id});expect((location as any).assign).not.toHaveBeenCalled();
});
it('distinguishes account recovery from an offline device',async()=>{
 const location=new URL('https://cloud.test:8445/');vi.stubGlobal('location',location);vi.stubGlobal('window',{location});vi.stubGlobal('fetch',vi.fn(async()=>new Response('{"account":null}')));
 await expect(collaborationDevices()).rejects.toMatchObject({code:'ACCOUNT_REQUIRED'});
});
it('binds collaboration navigation to a known online device, preserving its route',()=>{const state={hostId:'mini',hosts:[{id:'air',name:'Air',online:true,url:'https://cloud.test/computers/air/'}]} as any;expect(collaborationURL(state,'air')).toBe('https://cloud.test/computers/air/?town=1&collaboration=air');expect(()=>collaborationURL(state,'other')).toThrow();state.hosts[0].online=false;expect(()=>collaborationURL(state,'air')).toThrow();});
it('old endpoints cannot be advertised as collaboration',()=>{expect(()=>assertCollaborationCapability({})).toThrow();expect(()=>assertCollaborationCapability({capabilities:{collaboration:1,history:true}})).not.toThrow();});

it('requires the embedded capability before preparing target rooms',()=>{expect(()=>assertCollaborationCapability({capabilities:{collaboration:1,history:true}},true)).toThrow(/更新/);expect(()=>assertCollaborationCapability({capabilities:{collaboration:1,collaborationFrame:1,history:true}},true)).not.toThrow();});
