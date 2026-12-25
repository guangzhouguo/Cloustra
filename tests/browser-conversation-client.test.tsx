import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {BrowserConversation} from '../src/client/BrowserConversation';
import {dispatchBrowserMessage} from '../src/client/BrowserWorkspace';
import type {BrowserJob} from '../src/shared/browser';
const job:BrowserJob={id:'job',requestId:'first',request:'比较100ZZ和99Pro',currentTurnId:'second',model:'deepseek-v4-flash',status:'completed',step:1,progress:'完成',view:null,sources:[],artifacts:[],error:null,createdAt:'2026-10-14',updatedAt:'2026-10-14',messages:[{id:'first',turnId:'first',role:'user',text:'比较100ZZ和99Pro',createdAt:'2026-10-14'},{id:'a1',turnId:'first',role:'assistant',text:'两款球拍的特点',createdAt:'2026-10-14'},{id:'second',turnId:'second',role:'user',text:'它们的最低价呢',createdAt:'2026-10-14'},{id:'a2',turnId:'second',role:'assistant',text:'报价核对结果',createdAt:'2026-10-14'}]};
it('renders chronological conversation and only the current assistant answer may own live actions',()=>{
 const calls:Array<{id:string;current:boolean}>=[];
 const html=renderToStaticMarkup(<BrowserConversation job={job} renderAnswer={(message,current)=>{calls.push({id:message.id,current});return <p>{message.text}</p>;}} renderPending={()=>null}/>);
 expect(html.indexOf('比较100ZZ')).toBeLessThan(html.indexOf('两款球拍'));expect(html.indexOf('两款球拍')).toBeLessThan(html.indexOf('它们的最低价'));expect(html.indexOf('它们的最低价')).toBeLessThan(html.indexOf('报价核对'));
 expect(calls).toEqual([{id:'a1',current:false},{id:'a2',current:true}]);
});
it('reconciles a lost followup by persisted message id without issuing another POST',async()=>{
 const calls:string[]=[];const body={requestId:'second',text:'它们的最低价呢',expectedTurnId:'first',model:'deepseek-v4-flash' as const};
 const result=await dispatchBrowserMessage('job',body,async path=>{calls.push(path);throw Error('timeout');},async path=>{calls.push(path);return job;});
 expect(result.messages).toHaveLength(4);expect(calls).toEqual(['/api/browser/jobs/job/messages','/api/browser/jobs/job?requestId=second']);
 await expect(dispatchBrowserMessage('job',{...body,text:'different'},async()=>job,async()=>job)).rejects.toThrow();
});
