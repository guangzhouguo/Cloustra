import {expect,it} from 'vitest';
import {matchRemoteCall,remoteContract} from '../src/shared/remote/registry';
const thread='11111111-1111-4111-8111-111111111111',doc='22222222-2222-4222-8222-222222222222',requestId='33333333-3333-4333-8333-333333333333';
const base=`/api/uw/codex/sessions/${thread}/documents`;
it('matches library, editable text, and unflattened document background destinations',()=>{
 for(const [method,path,body] of [
  ['GET',base+'/library?q=notes&offset=0',undefined],['POST',base+'/library/add',{id:'saved:'+thread+':'+doc}],
  ['GET',base+'/manager?scope=project&app=wps&type=document',undefined],
  ['POST',base+'/manager/settings',{revision:0,pins:['wps'],collections:[]}],
  ['POST',base+'/manager/open',{id:'saved:'+thread+':'+doc}],
  ['GET',`${base}/${doc}/text?revision=1`,undefined],['POST',`${base}/${doc}/text`,{requestId,revision:1,text:'Updated'}],
  ['GET',`${base}/${doc}/background/page-sizes?revision=1`,undefined],['GET',`${base}/${doc}/background/pages/1?revision=1`,undefined],['GET',`${base}/${doc}/background/pages/1/image?revision=1`,undefined],
 ] as const)expect(matchRemoteCall(method,path,body),path).not.toBeNull();
});
it('accepts editable variable-width ink and rejects duplicate object identities',()=>{
 const object={id:requestId,page:1,type:'ink',strokeWidth:5,points:[{x:.1,y:.1,width:.2},{x:.2,y:.3,width:12}]};
 const body={requestId,revision:0,edits:[],ink:{version:1,objects:[object]}};
 expect(matchRemoteCall('POST',`${base}/${doc}/save`,body)).not.toBeNull();
 expect(matchRemoteCall('POST',`${base}/${doc}/save`,{...body,ink:{version:1,objects:[object,object]}})).toBeNull();
});
it('keeps native DOCX save identity separate from the resumable binary transfer identity',()=>{
 const call=matchRemoteCall('POST',`${base}/${doc}/native?requestId=${requestId}&revision=1&uploadId=${doc}&name=Edited.docx&mime=application%2Foctet-stream`);
 expect(call).not.toBeNull();expect(remoteContract(call!.operation)).toMatchObject({bodyKind:'binary',receiptOwner:'domain',bodyLimit:50*1024*1024});
 expect(call!.query.requestId).toBe(requestId);expect(call!.query.uploadId).toBe(doc);
 expect(matchRemoteCall('POST',`${base}/${doc}/native?requestId=${requestId}&revision=101`)).not.toBeNull();
 expect(matchRemoteCall('POST',`${base}/${doc}/native?requestId=${requestId}&revision=2147483648`)).toBeNull();
});
it('bounds edited text by UTF-8 bytes and rejects binary control characters',()=>{
 expect(matchRemoteCall('POST',`${base}/${doc}/text`,{requestId,revision:0,text:'中'.repeat(43000)})).not.toBeNull();
 for(const text of ['中'.repeat(44000),'hidden\u0000byte'])expect(matchRemoteCall('POST',`${base}/${doc}/text`,{requestId,revision:0,text})).toBeNull();
});
