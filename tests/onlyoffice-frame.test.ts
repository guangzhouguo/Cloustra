import {expect,it} from 'vitest';
import {openEditorSession} from '../src/client/application-center/onlyoffice-frame';

const host='http://127.0.0.1:18483',remote='https://cloud.example',relay='http://'+'a'.repeat(32)+'.localhost:49152';
const session=(origin:string)=>({sessionId:'session',apiScriptUrl:origin+'/docs/web-apps/apps/api/documents/api.js',config:{},name:'a.docx',revision:1});
it('binds the browser-visible relay before opening the editing session and preserves the Docs path',async()=>{
  const calls:string[]=[];
  const {frame}=await openEditorSession(host,remote,'channel',{origin:async()=>{calls.push('relay');return relay;}},async observed=>{
    calls.push('POST '+observed);return session(host);
  });
  expect(calls).toEqual(['relay','POST '+relay]);
  expect(frame.origin).toBe(relay);expect(frame.pathname).toBe('/docs/cloustra-editor.html');
  const noOpen=async()=>{throw Error('unexpected session POST');};
  await expect(openEditorSession(host,remote,'channel',undefined,noOpen)).rejects.toThrow('升级');
  await expect(openEditorSession(host.replace('http:','https:'),remote,'channel',undefined,noOpen)).rejects.toThrow('本地 HTTPS');
  for(const fake of ['http://localhost:4327',relay+'/other',relay.replace('.localhost:', '.example:')]){
    await expect(openEditorSession(host,remote,'channel',{origin:async()=>fake},noOpen)).rejects.toThrow('无法建立');
  }
  const independent='https://docs.example';
  const direct=await openEditorSession(independent,remote,'channel',undefined,async observed=>{
    expect(observed).toBeUndefined();return session(independent);
  });
  expect(direct.frame.origin).toBe(independent);
});

it('selects one authenticated host view before session creation when the native relay is missing or unavailable',async()=>{
  for(const bridge of [undefined,{origin:async()=>{throw Error('old desktop');}}]){
    const origins:(string|undefined)[]=[];
    const result=await openEditorSession(host,remote,'channel',bridge,async value=>{origins.push(value);return session(host);},{hostView:1,restrictedConsole:true});
    expect(result.hostView).toBe(true);expect(origins).toEqual([undefined]);
  }
  const native=await openEditorSession(host,remote,'channel',{origin:async()=>relay},async()=>session(host),{hostView:1,restrictedConsole:true});
  expect(native.hostView).toBe(false);expect(native.frame.origin).toBe(relay);
  const local=await openEditorSession(host,'http://127.0.0.1:4327','channel',undefined,async()=>session(host),{hostView:1});
  expect(local.hostView).toBe(false);
  const external='https://docs.example';
  const browser=await openEditorSession(external,remote,'channel',undefined,async()=>session(external),{hostView:1});
  expect(browser.hostView).toBe(false);expect(browser.frame.origin).toBe(external);
});
