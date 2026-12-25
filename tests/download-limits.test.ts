import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {it,expect,vi} from 'vitest';
import {DirectTransfers} from '../src/server/direct-transfers';
import * as snapshots from '../src/server/direct-download-snapshots';
import {downloadManifestSchema} from '../src/shared/remote/transfers';
import {DirectTransferStore,type TransferRow} from '../src/server/direct-transfer-store';
it('accepts large exact download lengths while rejecting invalid byte counts',()=>{
 const manifest={id:randomUUID(),name:'large.pdf',mime:'application/pdf',size:5*1024**3,version:'x',sha256:'a'.repeat(64),blockBytes:65536};
 expect(downloadManifestSchema.parse(manifest).size).toBe(5*1024**3);
 for(const size of [-1,.5,Infinity,NaN,Number.MAX_SAFE_INTEGER+1])expect(()=>downloadManifestSchema.parse({...manifest,size})).toThrow();
});
it('reserves more than two large downloads without an artificial staging quota',async()=>{
 const root=await mkdtemp(join(tmpdir(),'download-limits-')),store=new DirectTransferStore(root,()=>1000);
 try{
  for(let n=0;n<3;n++){
   const row:TransferRow={id:randomUUID(),owner:'owner',kind:'download',metadata:'{}',state:'downloading',confirmedBytes:0,hashes:'[]',updatedAt:1000,reserved:5*1024**3,resultDigest:null,businessId:null,completedAt:null};
   expect(()=>store.reserve(row)).not.toThrow();expect(store.row(row.id)?.reserved).toBe(row.reserved);
  }
 }finally{store.close();await rm(root,{recursive:true,force:true});}
});

it('opens a file above 4 GiB through the download service',async()=>{
 const root=await mkdtemp(join(tmpdir(),'large-download-')),size=5*1024**3;
 const freeze=vi.spyOn(snapshots,'freezeDownload').mockResolvedValue('a'.repeat(64));
 const service=new DirectTransfers({dataDir:root,resolveFile:async()=>({path:'/synthetic-large-file',size,name:'large.bin',mime:'application/octet-stream'}),finalize:async()=>({status:200,body:{}}),lookupReceipt:async()=>undefined});
 const context={accessMode:'local' as const,csrfToken:'test',principal:{computerId:'test',sessionId:'test',origin:'local',preview:false},signal:new AbortController().signal,assertAuthorized(){}};
 try{const manifest=await service.openDownload(context,{operation:'core.attachment',params:{id:randomUUID()},query:{}});expect(manifest.size).toBe(size);expect(freeze).toHaveBeenCalledOnce();await service.release(context,manifest.id);}
 finally{freeze.mockRestore();service.close();await rm(root,{recursive:true,force:true});}
});
