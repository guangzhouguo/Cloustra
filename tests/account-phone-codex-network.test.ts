import {expect,it,vi} from 'vitest';
import {phoneCodexEnvironment} from '../src/server/phone-codex';

function settings(values:Record<string,string>){
 return vi.fn(async(schema:string,key:string)=>values[schema+'.'+key]??'');
}
const manual={
 'org.gnome.system.proxy.mode':'manual','org.gnome.system.proxy.use-same-proxy':'false',
 'org.gnome.system.proxy.https.host':'127.0.0.1','org.gnome.system.proxy.https.port':'8001',
 'org.gnome.system.proxy.http.host':'::1','org.gnome.system.proxy.http.port':'8002',
};
it('uses the Windows manual HTTPS proxy only for the phone planner child',async()=>{
 const env={NO_PROXY:'localhost'},read=vi.fn(async()=>'http=10.0.0.8:8080; https=[::1]:7890');
 expect(await phoneCodexEnvironment(env,'win32',undefined,read)).toEqual({...env,HTTPS_PROXY:'http://[::1]:7890',https_proxy:'http://[::1]:7890'});
 expect(env).toEqual({NO_PROXY:'localhost'});
 expect((await phoneCodexEnvironment({},'win32',undefined,async()=>'127.0.0.1:8000')).HTTPS_PROXY).toBe('http://127.0.0.1:8000');
 const explicit={https_proxy:'configured'};read.mockClear();
 expect(await phoneCodexEnvironment(explicit,'win32',undefined,read)).toBe(explicit);expect(read).not.toHaveBeenCalled();
 for(const value of ['', 'https=other.example:7890','http=localhost:8080','localhost:65536','localhost:0','http://user@localhost:8080','localhost:8080/path']){
  expect(await phoneCodexEnvironment(env,'win32',undefined,async()=>value)).toBe(env);
 }
 expect(await phoneCodexEnvironment(env,'win32',undefined,async()=>{throw Error('unavailable');})).toBe(env);
});
it('uses the configured HTTPS route for the Codex child started by a Linux desktop',async()=>{
 const env={NO_PROXY:'localhost'},read=settings(manual);
 expect(await phoneCodexEnvironment(env,'linux',read)).toEqual({...env,HTTPS_PROXY:'http://127.0.0.1:8001',https_proxy:'http://127.0.0.1:8001'});
 expect(env).toEqual({NO_PROXY:'localhost'});
 expect((await phoneCodexEnvironment({},'linux',settings({...manual,'org.gnome.system.proxy.use-same-proxy':'true'}))).HTTPS_PROXY).toBe('http://[::1]:8002');
});
it('respects explicit routes and limits discovery to configured local manual proxies',async()=>{
 const read=settings(manual),env={ALL_PROXY:'existing'};
 expect(await phoneCodexEnvironment(env,'linux',read)).toBe(env);
 expect(await phoneCodexEnvironment({},'darwin',read)).toEqual({});expect(read).not.toHaveBeenCalled();
 for(const change of [{'org.gnome.system.proxy.mode':'auto'},{'org.gnome.system.proxy.https.host':'other.example'},{'org.gnome.system.proxy.https.port':'65536'}] as Record<string,string>[]){
  expect(await phoneCodexEnvironment({},'linux',settings({...manual,...change}))).toEqual({});
 }
});
