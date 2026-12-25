import {afterEach,expect,it,vi} from 'vitest';
import {readAccountDevices,selectedDeviceURL} from '../src/client/account-devices';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222',owner='33333333-3333-4333-8333-333333333333';
const state={account:{id:owner},session:{id:b},csrfToken:'c'.repeat(64),hostId:a,accountOrigin:'https://hub.example',development:true,hosts:[{id:a,name:'A',url:'https://hub.example/computers/'+a+'/',developmentUrl:'https://hub.example:8445/'},{id:b,name:'B',url:'https://hub.example/computers/'+b+'/',developmentUrl:'https://hub.example:8446/'}]};
function page(){const location=new URL('https://hub.example:8445/');vi.stubGlobal('window',{location});vi.stubGlobal('location',location);}
afterEach(()=>vi.unstubAllGlobals());
it('keeps development on the current host without forcing it onto another selected computer',async()=>{
 page();vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(state))));
 const value=await readAccountDevices();expect(value?.hostId).toBe(a);expect(fetch).toHaveBeenCalledOnce();
 expect(selectedDeviceURL(value!,a)).toBe('https://hub.example:8445/?app=codex');
 expect(selectedDeviceURL(value!,b)).toBe('https://hub.example/computers/'+b+'/?app=codex');
 expect(selectedDeviceURL(value!,b,true)).toBe('https://hub.example:8446/?app=codex');
 expect(selectedDeviceURL(value!,b,false)).toBe('https://hub.example/computers/'+b+'/?app=codex');
});
it('rejects a directory that changes the account authority or binds this port to a different host',async()=>{
 page();for(const invalid of [{...state,accountOrigin:'https://evil.example'},{...state,hostId:b},{...state,hosts:state.hosts.map(h=>({...h,developmentUrl:'https://evil.example:8445/'}))}]){
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(invalid))));await expect(readAccountDevices()).rejects.toThrow();
 }
});
