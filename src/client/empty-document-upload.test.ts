import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {uploadMetadataSchema} from '../shared/remote/transfers';
import type {RemoteCall} from '../shared/remote/contracts';

vi.mock('./direct-business-peer',()=>({NativeDirectBusinessPeer:class {
  capabilities={version:'direct-business-v2',json:true,files:true,events:true,access:true,verification:true};
  async start(){} close(){} async requestRemote(){throw Error('Expected a binary transfer');} async refreshAccess(){return {mode:'public',paired:true,enabled:true};}
}}));
const threadId='11111111-1111-4111-8111-111111111111',docId='22222222-2222-4222-8222-222222222222';
const emptyHash='e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const call:RemoteCall={operation:'documents.postCodexSessionsByThreadIdDocumentsUpload',params:{threadId},query:{}};
beforeEach(()=>{
  vi.resetModules();const values=new Map<string,string>();
  vi.stubGlobal('indexedDB',new IDBFactory());
  vi.stubGlobal('window',Object.assign(new EventTarget(),{location:new URL(`https://fixture.invalid/computers/${threadId}/`),localStorage:{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)}}));
  vi.stubGlobal('fetch',vi.fn(async()=>{throw Error('HTTP blocked');}));
});
afterEach(async()=>{const api=await import('./api');api.getDirectController().dispose();vi.unstubAllGlobals();});
async function access(direct:boolean){
  const api=await import('./api');api.setAccessMode('public');api.setToken('synthetic');
  if(direct){api.setDirectActive(true);api.getDirectController().setPreference('direct');await vi.waitFor(()=>expect(api.getDirectController().snapshot.state).toBe('ready'));}
  return api;
}
it.each(['empty.txt','empty.MD'])('uploads %s through direct admission and completion without a data block',async name=>{
  const api=await access(true),lease=api.getDirectController().captureBusiness();lease.release();
  const commands:string[]=[],saved={id:docId,threadId,revision:0};let id='';
  lease.peer.transfer=async command=>{
    commands.push(command.kind);
    if(command.kind==='upload-create'){
      const metadata=uploadMetadataSchema.parse(command.metadata);id=metadata.id;
      expect(metadata).toMatchObject({name,size:0,sha256:emptyHash,purpose:{operation:call.operation}});
      return {status:200,body:{id,state:'uploading',confirmedBytes:0}};
    }
    if(command.kind==='upload-complete'){expect(command.id).toBe(id);return {status:201,body:saved};}
    throw Error('Unexpected transfer');
  };
  lease.peer.writeStream=vi.fn();
  await expect(api.uploadUwDocument(threadId,new File([],name))).resolves.toEqual(saved);
  expect(commands).toEqual(['upload-create','upload-complete']);expect(lease.peer.writeStream).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();
});
it.each(['empty.txt','empty.MD'])('uploads %s through cloud with an exact empty body and original filename',async name=>{
  const api=await access(false),saved={id:docId,threadId,revision:0};
  vi.mocked(fetch).mockImplementation(async(input,init)=>{
    expect(String(input)).toContain(`/api/uw/codex/sessions/${threadId}/documents/upload`);
    expect(new Headers(init?.headers).get('X-File-Name')).toBe(name);
    expect((init?.body as Blob).size).toBe(0);return Response.json(saved,{status:201});
  });
  await expect(api.uploadUwDocument(threadId,new File([],name))).resolves.toEqual(saved);expect(fetch).toHaveBeenCalledTimes(1);
});
it('rejects zero-byte nontext documents and all other upload operations before dispatch',async()=>{
  const api=await access(true),transport=await import('./remote-transport'),lease=api.getDirectController().captureBusiness();lease.release();lease.peer.transfer=vi.fn();
  const cases:Array<[RemoteCall,string]>=[
    ...['empty.pdf','empty.png','empty.docx'].map(name=>[call,name] as [RemoteCall,string]),
    [{operation:'core.uploadAttachment',params:{},query:{}},'empty.txt'],
    [{operation:'core.uploadCodexImage',params:{},query:{}},'empty.md'],
    [{operation:'paint.postPaintLibraryUpload',params:{},query:{}},'empty.txt'],
    [{operation:'documents.postCodexSessionsByThreadIdDocumentsByDocIdNative',params:{threadId,docId},query:{requestId:crypto.randomUUID(),revision:'0'}},'empty.md'],
  ];
  for(const [purpose,name] of cases){
    expect(uploadMetadataSchema.safeParse({id:crypto.randomUUID(),purpose,name,mime:'application/octet-stream',size:0,sha256:emptyHash}).success).toBe(false);
    await expect(transport.uploadRemote(purpose,new File([],name))).rejects.toThrow('文件不符合上传限制');
  }
  expect(lease.peer.transfer).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();
});
