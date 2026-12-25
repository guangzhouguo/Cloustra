import {describe,expect,it} from 'vitest';
import {visibleDocumentPage,documentSendRequest,type DocumentSendAttempt} from '../src/client/uw-document-client';

const previous:DocumentSendAttempt={requestId:'first-request',revision:3,note:'第一次意见'};

describe('explicit document send versus unresolved retry',()=>{
  it('uses the current note and a fresh request when explicitly sending a previously handed-off image again',()=>{
    const handedOff={...previous,handedOff:true as const};
    const next=documentSendRequest(handedOff,3,'  请重新处理这张图片  ',()=> 'second-request');
    expect(next).toEqual({requestId:'second-request',revision:3,note:'请重新处理这张图片'});
    expect(handedOff).toEqual({...previous,handedOff:true});
  });
  it('allows explicit new sends after a terminal receipt even when its original envelope has no handedOff flag',()=>{
    const next=documentSendRequest(previous,3,'补充要求',()=> 'new-request',true);
    expect(next).toEqual({requestId:'new-request',revision:3,note:'补充要求'});
    expect(documentSendRequest(previous,4,'新版本要求',()=> 'revision-request',true)).toEqual({requestId:'revision-request',revision:4,note:'新版本要求'});
  });
  it('reuses exactly the unresolved request without allocating an ID or overwriting its original note',()=>{
    const shouldNotAllocate=()=>{throw new Error('must reuse unresolved request');};
    expect(documentSendRequest(previous,3,'用户后来输入的文字',shouldNotAllocate)).toBe(previous);
    expect(()=>documentSendRequest(previous,4,'新版本要求',shouldNotAllocate)).toThrow('核对');
    expect(previous).toEqual({requestId:'first-request',revision:3,note:'第一次意见'});
  });
  it('keeps a lost reply to the second explicit send attached to that second request',()=>{
    const first=documentSendRequest(null,0,' 首次发送 ',()=> 'first');
    const second=documentSendRequest({...first,handedOff:true},0,'第二次发送',()=> 'second');
    const retry=documentSendRequest(second,0,'不应覆盖待核对的内容',()=> 'must-not-use');
    expect(first).toEqual({requestId:'first',revision:0,note:'首次发送'});
    expect(retry).toEqual({requestId:'second',revision:0,note:'第二次发送'});expect(retry).not.toHaveProperty('handedOff');
  });
});

it('captures the page at explicit Send and never rebinds a pending request on scroll',()=>{
 const sent=documentSendRequest(null,3,'总结这一页',()=> 'one',false,undefined,2);
 expect(sent.focusPage).toBe(2);
 expect(documentSendRequest(sent,3,'总结这一页',()=> 'two',false,undefined,4)).toEqual(sent);
 expect(documentSendRequest(sent,3,'Hello',()=> 'two',true,undefined,4).focusPage).toBe(4);
});
it('takes the most visible PDF page only when the viewport contains a page',()=>{
 const page=(documentPage:string,top:number,bottom:number)=>({dataset:{documentPage},getBoundingClientRect:()=>({top,bottom})});
 const element=(top:number,bottom:number)=>({
  getBoundingClientRect:()=>({top,bottom}),
  querySelectorAll:()=>[page('1',0,80),page('2',90,230),page('3',240,430)],
 }) as unknown as HTMLElement;
 expect(visibleDocumentPage(element(60,250))).toBe(2);
 expect(visibleDocumentPage(element(450,550))).toBeUndefined();
 expect(visibleDocumentPage(null)).toBeUndefined();
});
