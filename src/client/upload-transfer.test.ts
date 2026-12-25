import {afterEach,describe,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {uploadTransfer,type TransferRequest} from './upload-transfer';
import {UploadTransportFailure} from './upload-transport';
const id='11111111-1111-4111-8111-111111111111';
const attachment={id:'22222222-2222-4222-8222-222222222222',name:'original.heic',mimeType:'image/heic',size:131073,url:'/api/attachments/22222222-2222-4222-8222-222222222222'};
const source=()=>Uint8Array.from({length:131073},(_,index)=>index%251).buffer;
const hash=(bytes:ArrayBuffer)=>createHash('sha256').update(Buffer.from(bytes)).digest('hex');
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});
function fixture(fail?:(request:TransferRequest,index:number)=>Promise<void>|void){
  const bytes=source(),calls:TransferRequest[]=[],stored:Buffer[]=[];let next=0,complete=false,finalized=0;
  const status=()=>({id,status:complete?'complete':'uploading',nextIndex:next,receivedBytes:Math.min(next*65536,bytes.byteLength),...(complete?{attachment}:{} )});
  const request=async(value:TransferRequest)=>{
    calls.push(value);await fail?.(value,calls.length);
    if(value.path==='/api/upload-transfers'){
      expect(value.body).toMatchObject({id,kind:'codex-images',name:'original.heic',mime:'image/heic',size:bytes.byteLength,sha256:hash(bytes)});return status();
    }
    if(value.method==='GET')return status();
    if(value.method==='PUT'){
      const index=Number(value.path.split('/').at(-1)),chunk=Buffer.from(await (value.body as Blob).arrayBuffer());
      expect(value.headers?.['X-Butler-Chunk-SHA256']).toBe(createHash('sha256').update(chunk).digest('hex'));
      if(index===next){stored.push(chunk);next++;}return status();
    }
    if(!complete){complete=true;finalized++;}return status();
  };
  const options={id,kind:'codex-images' as const,name:'original.heic',mime:'image/heic',bytes,signal:new AbortController().signal,request};
  return {options,calls,stored,status,request,get finalized(){return finalized;}};
}
describe('recoverable original-byte upload',()=>{
  it('sends exact 64KiB chunks and retries only a chunk that status confirms missing',async()=>{
    let failed=false;const f=fixture(request=>{if(request.method==='PUT'&&request.path.endsWith('/1')&&!failed){failed=true;throw new UploadTransportFailure('NETWORK');}});
    expect(await uploadTransfer(f.options)).toEqual(attachment);
    expect(f.calls.filter(call=>call.method==='PUT').map(call=>call.path.split('/').at(-1))).toEqual(['0','1','1','2']);
    expect(f.stored.map(part=>part.length)).toEqual([65536,65536,1]);expect(Buffer.concat(f.stored)).toEqual(Buffer.from(f.options.bytes));expect(f.finalized).toBe(1);
  });
  it('does not resend a committed chunk or completion when acknowledgements are lost',async()=>{
    const f=fixture();let lostChunk=false,lostComplete=false;
    const request=async(value:TransferRequest)=>{const result=await f.request(value);if(value.method==='PUT'&&!lostChunk){lostChunk=true;throw new UploadTransportFailure('NETWORK');}if(value.path.endsWith('/complete')&&!lostComplete){lostComplete=true;throw new UploadTransportFailure('NETWORK');}return result;};
    expect(await uploadTransfer({...f.options,request})).toEqual(attachment);
    expect(f.calls.filter(call=>call.method==='PUT')).toHaveLength(3);expect(f.calls.filter(call=>call.path.endsWith('/complete'))).toHaveLength(1);expect(f.finalized).toBe(1);
  });
  it.each([401,403,409])('stops immediately after terminal HTTP %i, including uncertain finalization',async status=>{
    const f=fixture(request=>{if(request.method==='PUT')throw Object.assign(new Error('rejected'),{status,code:status===409?'UPLOAD_FINALIZATION_UNCERTAIN':undefined});});
    await expect(uploadTransfer(f.options)).rejects.toMatchObject({status});expect(f.calls.filter(call=>call.method==='GET')).toHaveLength(0);expect(f.calls.filter(call=>call.method==='PUT')).toHaveLength(1);
  });
  it('stops recovery immediately when cancelled and never resumes file bytes',async()=>{
    const controller=new AbortController();const f=fixture(request=>{if(request.method==='PUT'){controller.abort();throw new UploadTransportFailure('NETWORK');}});
    await expect(uploadTransfer({...f.options,signal:controller.signal})).rejects.toMatchObject({name:'AbortError'});expect(f.calls.filter(call=>call.method==='GET')).toHaveLength(0);
  });
  it('bounds retries when an unacknowledged chunk repeatedly fails',async()=>{
    const f=fixture(request=>{if(request.method==='PUT')throw new UploadTransportFailure('NETWORK');});
    await expect(uploadTransfer(f.options)).rejects.toMatchObject({code:'NETWORK'});expect(f.calls.filter(call=>call.method==='PUT')).toHaveLength(3);expect(f.calls.filter(call=>call.method==='GET')).toHaveLength(3);
  });
  it('reports confirmed bytes plus actual current chunk progress and waits at processing for attachment',async()=>{
    const f=fixture(),progress:unknown[]=[];
    const request=async(value:TransferRequest)=>{if(value.method==='PUT'){value.onProgress?.({phase:'uploading',loaded:7,total:(value.body as Blob).size});}return f.request(value);};
    await uploadTransfer({...f.options,request,onProgress:value=>progress.push(value)});
    expect(progress).toContainEqual({phase:'uploading',loaded:65543,total:131073});expect(progress.at(-1)).toEqual({phase:'processing',loaded:131073,total:131073});
  });
  it('bounds stalled chunk and recovery reads, aborting each request without more file sends',async()=>{
    vi.useFakeTimers();vi.spyOn(crypto.subtle,'digest').mockResolvedValue(new ArrayBuffer(32));
    const stalled:TransferRequest[]=[];
    const pending=uploadTransfer({id,kind:'codex-images',name:'test.png',mime:'image/png',bytes:new ArrayBuffer(1),signal:new AbortController().signal,request:async value=>{
      if(value.path==='/api/upload-transfers')return {id,status:'uploading',nextIndex:0,receivedBytes:0};
      stalled.push(value);return new Promise(()=>{});
    }}).catch(error=>error);
    await vi.advanceTimersByTimeAsync(61501);
    expect(await pending).toMatchObject({code:'TIMEOUT'});expect(stalled.map(value=>value.method)).toEqual(['PUT','GET','GET','GET']);expect(stalled.every(value=>value.signal.aborted)).toBe(true);
  });
});
