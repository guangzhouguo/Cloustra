import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';

vi.mock('./direct-business-peer',()=>({NativeDirectBusinessPeer:class {
  capabilities={version:'direct-business-v2',json:true,files:true,events:true,access:true,verification:true};
  async start(){} close(){} async requestRemote(){throw Error('Expected a binary transfer');} async refreshAccess(){return {mode:'public',paired:true,enabled:true};}
}}));
const threadId='11111111-1111-4111-8111-111111111111',docId='22222222-2222-4222-8222-222222222222',requestId='33333333-3333-4333-8333-333333333333';
const path=`/api/uw/codex/sessions/${threadId}/documents/${docId}/native?requestId=${requestId}&revision=2`;
const saved={id:docId,threadId,revision:3};
beforeEach(()=>{
  vi.resetModules();const values=new Map<string,string>();
  vi.stubGlobal('indexedDB',new IDBFactory());
  vi.stubGlobal('window',Object.assign(new EventTarget(),{location:new URL(`https://fixture.invalid/computers/${threadId}/`),localStorage:{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)}}));
  vi.stubGlobal('fetch',vi.fn(async()=>{throw Error('HTTP blocked');}));
});
afterEach(async()=>{const api=await import('./api');api.getDirectController().dispose();vi.unstubAllGlobals();});
async function access(direct=false){
  const api=await import('./api');api.setAccessMode('public');api.setToken('synthetic');
  if(direct){api.setDirectActive(true);api.getDirectController().setPreference('direct');await vi.waitFor(()=>expect(api.getDirectController().snapshot.state).toBe('ready'));}
  return api;
}
it('sends native Word bytes through the selected direct file transport with the original save identity',async()=>{
  const api=await access(true),lease=api.getDirectController().captureBusiness();lease.release();
  let transferId='',purpose:unknown;const blocks:Uint8Array[]=[];
  lease.peer.transfer=async command=>{
    if(command.kind==='upload-create'){transferId=command.metadata.id;purpose=command.metadata.purpose;return {status:200,body:{id:transferId,state:'uploading',confirmedBytes:0}};}
    if(command.kind==='upload-complete')return {status:200,body:saved};
    throw Error('Unexpected transfer');
  };
  lease.peer.writeStream=async(id,_index,bytes)=>{blocks.push(bytes);return {status:200,body:{id,state:'uploading',confirmedBytes:bytes.length}};};
  const bytes=new TextEncoder().encode('synthetic docx bytes');
  await expect(api.apiSaveDocx(path,bytes.buffer)).resolves.toEqual(saved);
  expect(purpose).toMatchObject({operation:'documents.postCodexSessionsByThreadIdDocumentsByDocIdNative',params:{threadId,docId},query:{requestId,revision:'2',uploadId:transferId}});
  expect(blocks).toEqual([bytes]);expect(fetch).not.toHaveBeenCalled();
});
it('allows an explicit same-save cloud retry after a lost reply without changing the business or upload identity',async()=>{
  const api=await access(),calls:Array<{path:string;id:string|null;bytes:Uint8Array}>=[];
  vi.mocked(fetch).mockImplementation(async(input,init)=>{
    calls.push({path:String(input),id:new Headers(init?.headers).get('X-Butler-Upload-Id'),bytes:new Uint8Array(await (init?.body as Blob).arrayBuffer())});
    if(calls.length===1)throw Error('Lost committed save response');
    return Response.json(saved);
  });
  const bytes=new TextEncoder().encode('same saved Word bytes');
  await expect(api.apiSaveDocx(path,bytes.buffer)).rejects.toThrow();expect(calls).toHaveLength(1);
  await expect(api.apiSaveDocx(path,bytes.buffer)).resolves.toEqual(saved);
  expect(calls).toHaveLength(2);expect(calls[1]).toEqual(calls[0]);
  expect(calls[0].path).toContain(`requestId=${requestId}&revision=2`);
});
it('does not replay an uncertain native Word save after switching from direct to cloud',async()=>{
  const api=await access(true),lease=api.getDirectController().captureBusiness();lease.release();
  lease.peer.transfer=async()=>{throw Error('Lost transfer admission');};
  const bytes=new TextEncoder().encode('synthetic docx bytes');
  await expect(api.apiSaveDocx(path,bytes.buffer)).rejects.toThrow();
  api.getDirectController().setPreference('cloud');
  await expect(api.apiSaveDocx(path,bytes.buffer)).rejects.toThrow();expect(fetch).not.toHaveBeenCalled();
});
