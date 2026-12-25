import {afterEach,describe,expect,it,vi} from 'vitest';
import {OFFICE_MESSAGE,OfficeFrameClient,officeFrameUrl,prepareOfficeFrame} from '../src/client/office-frame-client';
import {cachedOfficeFont,isOfficeFontAsset} from '../src/client/office/font-cache';
import {officeAssetHeaders} from '../src/server/office-assets';
const origin='https://butler.example';
function bridge(){
  const target={postMessage:vi.fn()},events={ready:vi.fn(),change:vi.fn(),save:vi.fn(),error:vi.fn()};
  const bytes=new Uint8Array([99,1,2,3,99]);
  const client=new OfficeFrameClient(target,origin,{bytes:bytes.subarray(1,4),title:'test.docx',theme:'dark',locked:false},events);
  const receive=(data:Record<string,unknown>,from:unknown=target,fromOrigin=origin)=>client.receive({source:from as Window,origin:fromOrigin,data:{channel:OFFICE_MESSAGE,...data}});
  const boot=()=>{receive({type:'boot'});return target.postMessage.mock.calls.at(-1)![0] as {session:string;bytes:ArrayBuffer};};
  return {client,target,events,receive,boot,bytes};
}
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
describe('Word editor frame protocol',()=>{
  it('reports pre-handshake startup failures only from the owned frame and ignores them after boot',()=>{
    const b=bridge();b.receive({type:'startup-error',message:'Word 编辑器未能启动'},{});expect(b.events.error).not.toHaveBeenCalled();
    b.receive({type:'startup-error',message:'Word 编辑器未能启动'});expect(b.events.error).toHaveBeenCalledWith('Word 编辑器未能启动');
    b.events.error.mockClear();b.boot();b.receive({type:'startup-error',message:'late'});expect(b.events.error).not.toHaveBeenCalled();b.client.dispose();
  });
  it('recovers a missed boot and sends the file only once to that frame instance',()=>{
    vi.useFakeTimers();const b=bridge();
    b.client.probe();vi.advanceTimersByTime(1100);
    expect(b.target.postMessage.mock.calls.filter(([m])=>m.type==='probe')).toHaveLength(2);
    b.receive({type:'boot',instance:'first'});b.receive({type:'boot',instance:'first'});vi.advanceTimersByTime(10000);
    expect(b.target.postMessage.mock.calls.filter(([m])=>m.type==='load')).toHaveLength(1);expect(b.events.error).not.toHaveBeenCalled();
    b.receive({type:'boot',instance:'replacement'});expect(b.events.error).toHaveBeenCalledOnce();b.client.dispose();
  });
  it('ignores foreign windows, origins and sessions before accepting changes',()=>{
    const b=bridge();b.receive({type:'boot'},{});b.receive({type:'boot'},b.target,'https://elsewhere.example');expect(b.target.postMessage).not.toHaveBeenCalled();
    const load=b.boot();expect([...new Uint8Array(load.bytes)]).toEqual([1,2,3]);expect(b.bytes.byteLength).toBe(5);
    b.receive({type:'change',session:'foreign'});expect(b.events.change).not.toHaveBeenCalled();
    b.receive({type:'ready',session:load.session});b.receive({type:'change',session:load.session});expect(b.events.ready).toHaveBeenCalledOnce();expect(b.events.change).toHaveBeenCalledOnce();b.client.dispose();
  });
  it('matches save responses to the request and keeps exact DOCX bytes',async()=>{
    const b=bridge(),load=b.boot(),result=b.client.save(),request=b.target.postMessage.mock.calls.at(-1)![0];
    b.receive({type:'serialized',session:load.session,requestId:'stale',bytes:new ArrayBuffer(1)});
    const bytes=new Uint8Array([80,75,3,4]).buffer;b.receive({type:'serialized',session:load.session,requestId:request.requestId,bytes});expect(await result).toBe(bytes);b.client.dispose();
  });
  it('rejects invalid export, timeout and closure without silently losing a save',async()=>{
    vi.useFakeTimers();const b=bridge(),load=b.boot();
    const invalid=b.client.save(),invalidCheck=expect(invalid).rejects.toThrow('文件无效'),request=b.target.postMessage.mock.calls.at(-1)![0];
    b.receive({type:'serialized',session:load.session,requestId:request.requestId,bytes:new ArrayBuffer(0)});await invalidCheck;
    const timeout=expect(b.client.save()).rejects.toThrow('超时');await vi.advanceTimersByTimeAsync(30000);await timeout;
    const close=expect(b.client.save()).rejects.toThrow('关闭');b.client.dispose();await close;
  });
  it('reports accidental reloads and sends the latest theme/lock state',()=>{
    const b=bridge();b.client.state('light',true);b.boot();expect(b.target.postMessage.mock.calls[0][0]).toMatchObject({theme:'light',locked:true});
    b.client.markSaved();expect(b.target.postMessage.mock.calls.at(-1)![0]).toMatchObject({type:'saved',session:b.target.postMessage.mock.calls[0][0].session});
    b.client.state('dark',false);expect(b.target.postMessage.mock.calls.at(-1)![0]).toMatchObject({type:'state',theme:'dark',locked:false});b.receive({type:'boot'});expect(b.events.error).toHaveBeenCalledOnce();b.client.dispose();
  });
});
describe('Word asset isolation',()=>{
  it('retires only the worker for this exact Office frame before reopening it',async()=>{
    const scope=origin+'/_developer-preview/r/build-1/office.html',unregister=vi.fn().mockResolvedValue(true),getRegistration=vi.fn().mockResolvedValue({scope,unregister});vi.stubGlobal('navigator',{serviceWorker:{getRegistration}});
    await prepareOfficeFrame('/_developer-preview/r/build-1/office.html?office-retry=1',origin);expect(getRegistration).toHaveBeenCalledWith(scope);expect(unregister).toHaveBeenCalledOnce();
    unregister.mockClear();getRegistration.mockResolvedValue({scope:origin+'/',unregister});await prepareOfficeFrame('/office.html',origin);expect(unregister).not.toHaveBeenCalled();
    await prepareOfficeFrame('https://other.example/office.html',origin);expect(getRegistration).toHaveBeenCalledTimes(2);
  });
  it('bounds cleanup and continues when the worker API is blocked or unresponsive',async()=>{
    vi.stubGlobal('navigator',{get serviceWorker(){throw new DOMException('blocked','SecurityError');}});await prepareOfficeFrame('/office.html',origin);
    vi.useFakeTimers();vi.stubGlobal('navigator',{serviceWorker:{getRegistration:()=>new Promise(()=>{})}});const cleanup=prepareOfficeFrame('/office.html',origin);await vi.advanceTimersByTimeAsync(1500);await cleanup;
  });
  it('loads Word from this computer and the same immutable build as its parent',()=>{
    const base='/computers/11111111-1111-4111-8111-111111111111';
    vi.stubGlobal('document',{querySelector:()=>({getAttribute:()=>base+'/_client/jiang-one'})});
    expect(officeFrameUrl(base+'/')).toBe(base+'/_client/jiang-one/office.html');
    expect(isOfficeFontAsset(new URL(origin+base+'/_client/jiang-one/assets/Carlito-Regular-abcdefgh.ttf'),origin)).toBe(true);
    vi.stubGlobal('document',{querySelector:()=>({getAttribute:()=>'/computers/22222222-2222-4222-8222-222222222222/_client/other'})});
    expect(officeFrameUrl(base+'/')).toBe(base+'/office.html');
  });
  it('keeps editor navigation in the selected preview and limits WASM to its frame',()=>{
    expect(officeFrameUrl('/')).toBe('/office.html');expect(officeFrameUrl('/_developer-preview/r/development-123/')).toBe('/_developer-preview/r/development-123/office.html');
    for(const path of ['/office.html','/_developer-preview/r/development-123/office.html'])expect(officeAssetHeaders(path)?.['Content-Security-Policy']).toContain("script-src 'self' 'wasm-unsafe-eval'");
    for(const path of ['/','/index.html','/api/office.html','/_developer-preview/r/../office.html','/assets/office.html'])expect(officeAssetHeaders(path)).toBeNull();
    expect(officeAssetHeaders('/office.html')?.['Content-Security-Policy']).toContain("frame-ancestors 'self'");
  });
  it('only caches same-origin hashed public fonts',()=>{
    expect(isOfficeFontAsset(new URL(origin+'/assets/Carlito-Regular-abcdefgh.ttf'),origin)).toBe(true);
    expect(isOfficeFontAsset(new URL(origin+'/_developer-preview/r/build-1/assets/Carlito-Regular-abcdefgh.ttf'),origin)).toBe(true);
    for(const url of ['https://elsewhere.example/assets/Carlito-abcdefgh.ttf',origin+'/api/documents/native/download',origin+'/assets/font.ttf',origin+'/assets/font-abcdefgh.ttf?token=secret'])expect(isOfficeFontAsset(new URL(url),origin)).toBe(false);
  });
  it('returns a substitute font without waiting for a stuck cache read or write',async()=>{
    vi.useFakeTimers();vi.stubGlobal('window',{location:{href:origin+'/office.html',origin}});
    const stalled=new Promise<never>(()=>{});const store={match:()=>stalled,put:()=>stalled};
    vi.stubGlobal('caches',{open:async()=>store});vi.stubGlobal('fetch',async()=>new Response('font'));
    const font=cachedOfficeFont(origin+'/assets/Carlito-abcdefgh.ttf');await vi.advanceTimersByTimeAsync(251);
    expect(await (await font).text()).toBe('font');
  });
  it('uses cached font bytes across preview versions and survives unavailable storage',async()=>{
    vi.stubGlobal('window',{location:{href:origin+'/office.html',origin}});
    const match=vi.fn().mockResolvedValue(new Response('cached')),network=vi.fn().mockResolvedValue(new Response('network'));
    vi.stubGlobal('caches',{open:vi.fn().mockResolvedValue({match})});vi.stubGlobal('fetch',network);
    expect(await (await cachedOfficeFont(origin+'/_developer-preview/r/build-2/assets/Carlito-abcdefgh.ttf')).text()).toBe('cached');expect(network).not.toHaveBeenCalled();expect(match).toHaveBeenCalledWith(origin+'/__office-font-cache__/Carlito-abcdefgh.ttf');
    vi.stubGlobal('caches',{open:vi.fn().mockRejectedValue(Error('private browser'))});expect(await (await cachedOfficeFont(origin+'/assets/Carlito-abcdefgh.ttf')).text()).toBe('network');expect(network.mock.calls[0][1]).toMatchObject({credentials:'omit'});
    await expect(cachedOfficeFont(origin+'/api/documents/secret')).rejects.toThrow('same-origin font');expect(network).toHaveBeenCalledOnce();
  });
});

describe('parallel Word file and frame loading',()=>{
  function delayed(){
    let resolve!:(value:Uint8Array)=>void,reject!:(error:Error)=>void;
    const bytes=new Promise<Uint8Array>((yes,no)=>{resolve=yes;reject=no;});
    const target={postMessage:vi.fn()},events={ready:vi.fn(),change:vi.fn(),save:vi.fn(),error:vi.fn()};
    const client=new OfficeFrameClient(target,origin,{bytes,title:'test.docx',theme:'dark',locked:false},events);
    const boot=()=>client.receive({source:target as unknown as Window,origin,data:{channel:OFFICE_MESSAGE,type:'boot'}});
    return {resolve,reject,target,events,client,boot};
  }
  it('boots before the file arrives and delivers exact bytes with current state',async()=>{
    const b=delayed();b.boot();expect(b.target.postMessage).not.toHaveBeenCalled();
    b.client.state('light',true);b.resolve(new Uint8Array([99,80,75,99]).subarray(1,3));await Promise.resolve();
    const load=b.target.postMessage.mock.calls.at(-1)![0];
    expect(load).toMatchObject({type:'load',theme:'light',locked:true});expect([...new Uint8Array(load.bytes)]).toEqual([80,75]);b.client.dispose();
  });
  it('does not deliver a late file to a closed or replaced editor',async()=>{
    const b=delayed();b.boot();b.client.dispose();b.resolve(new Uint8Array([80,75]));await Promise.resolve();
    b.boot();expect(b.target.postMessage).not.toHaveBeenCalled();expect(b.events.error).not.toHaveBeenCalled();
  });
  it('reports failed file transfers without an unhandled rejection',async()=>{
    const b=delayed();b.boot();b.reject(Error('network'));await Promise.resolve();await Promise.resolve();
    expect(b.events.error).toHaveBeenCalledWith(expect.stringContaining('文件读取失败'));expect(b.target.postMessage).not.toHaveBeenCalled();b.client.dispose();
  });
  it('bounds Word snapshot replies and only accepts matching assistance acknowledgements',async()=>{
    const b=bridge(),load=b.boot(),capture=b.client.snapshotWord(),request=b.target.postMessage.mock.calls.at(-1)![0];
    b.receive({type:'word-assistance-result',session:'foreign',requestId:request.requestId,value:[]});
    b.receive({type:'word-assistance-result',session:load.session,requestId:request.requestId,value:[{id:'paragraph-1',text:'Live draft'}]});expect(await capture).toEqual([{id:'paragraph-1',text:'Live draft'}]);
    const applying=b.client.applyWord({id:'one',paragraphId:'paragraph-1',before:'Live draft',after:'Better draft'}),apply=b.target.postMessage.mock.calls.at(-1)![0];
    b.receive({type:'word-assistance-result',session:load.session,requestId:apply.requestId,value:true});await applying;
    const closed=expect(b.client.snapshotWord()).rejects.toThrow('关闭');b.client.dispose();await closed;
  });

});
