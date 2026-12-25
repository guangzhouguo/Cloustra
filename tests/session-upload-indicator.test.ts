import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {beforeEach,expect,it,vi} from 'vitest';
import {CodexSessionRow} from '../src/client/CodexSessionMenu';

const fixture=vi.hoisted(()=>({rows:[] as {id:number;scope:string;threadId:string;kind:string;name:string;loaded:number;total:number;phase:string}[]}));
vi.mock('../src/client/remote-transport',async original=>({...await original<object>(),getRemoteTransfers:()=>fixture.rows}));
vi.mock('../src/client/message-route',async original=>({...await original<object>(),directBrowserScope:()=> 'current'}));
const row=(id:string)=>renderToStaticMarkup(createElement(CodexSessionRow,{thread:{id,title:id},selected:false,onSelect(){},children:id}));
beforeEach(()=>{fixture.rows=[];});
it('combines uploads beside their own session without showing other sessions or accounts',()=>{
 fixture.rows=[
  {id:1,scope:'current',threadId:'a',kind:'upload',name:'one.jpg',loaded:50,total:100,phase:'uploading'},
  {id:2,scope:'current',threadId:'a',kind:'upload',name:'two.jpg',loaded:0,total:100,phase:'queued'},
  {id:3,scope:'other-account',threadId:'a',kind:'upload',name:'private.jpg',loaded:0,total:1,phase:'queued'},
 ];
 const html=row('a');expect(html).toContain('上传 2 项 · 25%');expect(html.match(/role="status"/g)).toHaveLength(1);
 expect(html).not.toContain('private.jpg');expect(row('b')).not.toContain('role="status"');
 fixture.rows=[];expect(row('a')).not.toContain('role="status"');
});
it('keeps completed bytes waiting for confirmation instead of claiming upload success',()=>{
 fixture.rows=[{id:1,scope:'current',threadId:'a',kind:'upload',name:'one.jpg',loaded:100,total:100,phase:'processing'}];
 expect(row('a')).toContain('上传 1 项 · 确认中');expect(row('a')).not.toContain('100%');
});
