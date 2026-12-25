import {randomUUID} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {expect,it,vi} from 'vitest';
import {DailyChromeCapture} from '../src/server/browser/daily-chrome/capture';
import type {DailyChromeSource} from '../src/server/browser/daily-chrome/source';
import {dailyChromeCommandSchema} from '../src/shared/daily-chrome';
import {DailyFeedbackExecutor} from '../src/shared/daily-chrome-feedback';
import {chromeActionSchema} from '../src/shared/remote/chrome-browser';

const documentId=randomUUID(),leaseId=randomUUID(),requestId=randomUUID();
const local={kind:'scroll',nodeId:12,top:160,left:0} as const;
const action={...local,mailList:true} as const;
const feedback={kind:'feedback',documentId,leaseId,seq:4,action};

it('retains ordinary scroll constraints and permits only marked top-level vertical feedback',()=>{
 expect(chromeActionSchema.safeParse({...local,top:-1,left:20,frameDocumentId:documentId}).success).toBe(true);
 expect(dailyChromeCommandSchema.safeParse({...feedback,action:local}).success).toBe(false);
 expect(dailyChromeCommandSchema.parse(feedback)).toEqual(feedback);
 for(const extra of [{mailList:false},{mailList:1},{top:-1},{top:Infinity},{top:10000001},{nodeId:0},
    {left:1},{frameDocumentId:documentId},{selector:'.mail-list'},{kind:'click'}]){
  expect(chromeActionSchema.safeParse({...action,...extra}).success).toBe(false);
  expect(dailyChromeCommandSchema.safeParse({...feedback,action:{...action,...extra}}).success).toBe(false);
 }
});

it('uses one scoped feedback command and reuses the original dispatch guard',async()=>{
 const command=vi.fn(async()=>{}),guard=vi.fn();
 const source={nativeDocumentId:documentId,command} as unknown as DailyChromeSource;
 const capture=new DailyChromeCapture(source);
 await capture.apply(local,leaseId,3,guard);
 expect(command).not.toHaveBeenCalled();
 await capture.apply(action,leaseId,4,guard,requestId);
 expect(command).toHaveBeenCalledExactlyOnceWith(feedback,{requestId,beforeDispatch:guard});
 await expect(capture.apply(action,leaseId,5,()=>{throw Error('lease expired');})).rejects.toThrow('lease expired');
 expect(command).toHaveBeenCalledTimes(1);
});

// Execute the exact renderer expression against synthetic DOM nodes. No page,
// credentials, browser processes or network are involved.
function fixture(href='https://wx.mail.qq.com/'){
 const style={visibility:'visible',overflowY:'auto',opacity:'1',pointerEvents:'auto'};
 const document={querySelectorAll:vi.fn((_selector:string)=>[] as unknown[])};
 class HTMLElement {
  ownerDocument=document;tagName='DIV';id='';className='mail-list virtual-list';
  isConnected=true;isContentEditable=false;clientWidth=500;clientHeight=200;scrollHeight=680;
  scrollTop=0;scrollLeft=17;ancestor='';getRootNode(){return this.ownerDocument;}
  closest(selector:string){return selector.split(',').includes(this.ancestor)?this:null;}
  querySelector(){return null;}
  get textContent(){throw Error('read text');}
  get value(){throw Error('read input');}
 }
 const pane=new HTMLElement(),mark=vi.fn(),command=vi.fn(async()=>{}),guard=vi.fn();
 const collector={documentId,node:(id:number)=>id===12?pane:null,mark};
 const window:{top?:unknown;__butlerChromeCollector:typeof collector}={__butlerChromeCollector:collector};
 window.top=window;
 const context={document,window,location:{href},URL,HTMLElement,getComputedStyle:()=>style};
 const executor=new DailyFeedbackExecutor({nativeDocumentId:documentId,command,
  evaluate:async<T>(script:string)=>runInNewContext(script,context) as T});
 return {pane,style,document,window,collector,command,mark,guard,executor,
  run:(top=160)=>executor.apply({...action,top},leaseId,4,guard,requestId)};
}

it.each(['mail.qq.com','wx.mail.qq.com','w.mail.qq.com'])('scrolls only the QQ pane at %s and confirms its lease and sequence',async host=>{
 const f=fixture('https://'+host+'/');
 await f.executor.apply(local,leaseId,3,f.guard);
 expect(f.pane.scrollTop).toBe(0);
 expect(f.mark).not.toHaveBeenCalled();
 await f.run();
 expect(f.pane.scrollTop).toBe(160);
 expect(f.mark).toHaveBeenCalledExactlyOnceWith(leaseId,4);
 expect(f.guard).toHaveBeenCalled();
 f.pane.className='vue-recycle-scroller';
 await f.run(1000);
 expect(f.pane.scrollTop).toBe(480);
 await f.run(0);
 expect(f.pane.scrollTop).toBe(0);
 expect(f.pane.scrollLeft).toBe(17);
 expect(f.command).not.toHaveBeenCalled();
});

it('rejects other origins, login and reading routes even if they expose identical node IDs',async()=>{
 for(const url of ['https://mail.google.com/','http://mail.qq.com/','https://mail.qq.com.example.org/',
  'https://mail.qq.com:444/','https://mail.qq.com/cgi-bin/loginpage','https://wx.mail.qq.com/#/readmail/1']){
  const f=fixture(url);
  await expect(f.run()).rejects.toThrow('not a mailbox');
  expect(f.pane.scrollTop).toBe(0);
  expect(f.mark).not.toHaveBeenCalled();
 }
});

it('rejects stale or embedded documents, protected areas and non-scrollable or unrelated nodes',async()=>{
 const cases:Array<(f:ReturnType<typeof fixture>)=>void>=[
  f=>{f.window.top={};}, f=>{f.collector.documentId=randomUUID();}, f=>{f.pane.isConnected=false;},
  f=>{f.pane.isContentEditable=true;}, f=>{f.pane.className='sidebar virtual-list';},
  f=>{f.pane.className='other';}, f=>{f.style.overflowY='hidden';}, f=>{f.pane.scrollHeight=200;},
  f=>{f.document.querySelectorAll.mockReturnValue([{getClientRects:()=>[{}]}]);},
  ...['form','dialog','#login_div','[role="textbox"]','[data-mail-body]','#readmail_table'].map(ancestor=>
   (f:ReturnType<typeof fixture>)=>{f.pane.ancestor=ancestor;})
 ];
 for(const change of cases){
  const f=fixture();change(f);
  await expect(f.run()).rejects.toThrow();
  expect(f.pane.scrollTop).toBe(0);
  expect(f.mark).not.toHaveBeenCalled();
  expect(f.command).not.toHaveBeenCalled();
 }
});
