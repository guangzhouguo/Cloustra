import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it,vi} from 'vitest';
import sharp from 'sharp';
import {WebmailText} from '../src/client/mail/WebmailText';
import {webSnapshot} from '../src/client/mail/webmail-save';
import {WebArchive} from '../src/server/mail/web-archive';
import {preparedWebmailBody} from '../src/server/mail/web-presentation';
import type {ChromeSourcePort} from '../src/server/browser/chrome/source';
import {DailyChromeSource} from '../src/server/browser/daily-chrome/source';
import {packChromeWire} from '../src/shared/chrome-wire';
import type {ChromeNode} from '../src/shared/chrome-browser';
import type {WebmailBody,WebmailProvider} from '../src/shared/webmail';
import {readWebmailDocument} from '../src/shared/webmail-document';
import {isWebmailPresentation,savedWebmailLink} from '../src/shared/webmail-presentation';
import {preparedWebArchiveSchema,webArchiveSchema} from '../src/shared/remote/mail';

const address='reader@example.test';
const link='https://github.com/example/project/actions/runs/12345';
const privateResource='https://images.example.test/logo?signature=private';
const image=(width:number)=>sharp({create:{width,height:width,channels:3,background:'red'}}).png().toBuffer();

async function setup(provider:WebmailProvider){
 const gmail=provider==='gmail';
 const url=gmail?'https://mail.google.com/mail/u/0/#inbox':'https://mail.qq.com/';
 const documentId='native-test-document';
 const nodes:ChromeNode[]=[
  gmail?{id:1,tag:'header',attrs:{id:'gb'},children:[{id:2,tag:'a',attrs:{'aria-label':'Google Account: '+address}}]}:
   {id:1,tag:'header',attrs:{id:'useraddr'},text:address},
  {id:3,tag:'h2',attrs:gmail?{class:'hP'}:{id:'subject'},text:'Build'},
  {id:4,tag:'span',attrs:gmail?{class:'gD'}:{id:'from'},text:'Build service'},
  {id:5,tag:'time',text:'2026年12月22日 11:05'},
  {id:6,tag:'div',attrs:gmail?{class:'a3s'}:{id:'mailContentContainer'},children:[
   {id:7,tag:'p',text:'Summary ',children:[{id:8,tag:'strong',text:'for project'}]},
   {id:9,tag:'a',attrs:{href:'#'},text:'View workflow run'},
   {id:10,tag:'a',attrs:{href:'#'},text:'https://example.test/disguised'},
   {id:11,tag:'table',children:[{id:12,tag:'tbody',children:[{id:13,tag:'tr',children:[
    {id:14,tag:'th',text:'Status'},{id:15,tag:'td',text:'Checked'},
   ]}]}]},
   {id:16,tag:'img',attrs:{alt:'Logo'},resourceUrl:privateResource},
   {id:17,tag:'img',attrs:{alt:'Inline'},resourceUrl:'data:image/png;base64,'+(await image(8)).toString('base64')},
   {id:18,tag:'img',attrs:{alt:'Unavailable'},resourceUrl:'https://tracker.example.test/log'},
   {id:19,tag:'img',attrs:{alt:'Pixel'},resourceUrl:'data:image/png;base64,'+(await image(1)).toString('base64')},
   {id:20,tag:'form',children:[{id:21,tag:'a',attrs:{href:'#'},text:'Sensitive'}]},
   {id:22,tag:'script',text:'Injected'},{id:23,tag:'span',style:{display:'none'},text:'Hidden message'},
  ]},
 ];
 class Anchor {
  constructor(readonly href:string){}
  closest(){return null;}
  hasAttribute(){return false;}
  getAttribute(name:string){return name==='href'?this.href:null;}
 }
 const anchors=new Map([[9,new Anchor(link)],[10,new Anchor('https://example.test/login?code=secret')]]);
 const origin={isConnected:true,contains:(target:Anchor)=>[...anchors.values()].includes(target)};
 const collector={documentId,revision:1,node:(id:number)=>id===6?origin:anchors.get(id)};
 // Exercise the reader's own fixed expression in a disposable context with
 // no network, filesystem or native browser connection.
 const call=vi.fn<ChromeSourcePort['call']>(async(_owner,_id,command,options)=>{
  options?.beforeDispatch?.();
  if(command.kind!=='protocol'||command.method!=='Runtime.evaluate')throw Error();
  const value=runInNewContext(String(command.params.expression),{window:{__butlerChromeCollector:collector},HTMLAnchorElement:Anchor});
  return {result:{value}};
 });
 const page=new DailyChromeSource('fixture','web-inbox-reader:'+provider,{call} as unknown as ChromeSourcePort);
 page.accept({kind:'source.navigation',documentId,url});
 page.accept({kind:'source.initial',documentId,data:JSON.stringify(packChromeWire({title:'Message',url,nodes,revision:1}))});
 const requestId='fixture-image';
 page.accept({kind:'network.response',url:privateResource,resourceType:'Image',status:200,mime:'image/png',requestId});
 page.accept({kind:'network.chunk',requestId,data:(await image(45)).toString('base64')});
 page.accept({kind:'network.end',requestId});
 const snapshot=page.snapshot();
 const body=readWebmailDocument(provider,snapshot).message!;
 return {body,page,snapshot,call,collector};
}

it.each(['gmail','qq'] as const)('restores safe %s formatting from Mini after the browser and database close',async provider=>{
 const {page,body,snapshot,call}=await setup(provider);
 const message=await preparedWebmailBody(page,snapshot,provider,body);
 expect(call).toHaveBeenCalledTimes(1);
 page.dispose();
 expect(message.rich).toBeDefined();
 expect(JSON.stringify(message)).not.toMatch(/private|tracker|secret|Hidden message|Sensitive|Injected/);
 const rows=[{key:body.key,subject:body.subject,from:body.from,date:body.date,preview:'Summary',unread:false,hasAttachments:false}];
 const input={provider,address,folder:'Inbox',rows,message};
 expect(webArchiveSchema.safeParse(input).success).toBe(false);
 const projected=webSnapshot({...input,state:'message',id:'room',note:'',updatedAt:1,next:false,previous:false});
 expect(webArchiveSchema.safeParse(projected).success).toBe(true);
 const dir=mkdtempSync(join(tmpdir(),'webmail-presentation-'));
 let db=new WebArchive(dir);
 try{
  const {id}=db.save(preparedWebArchiveSchema.parse(input));
  db.close();
  db=new WebArchive(dir);
  db.save(webArchiveSchema.parse(projected));
  const cached=db.read(id,undefined,true).bodies?.[0];
  expect(cached).toEqual(message);
  const html=renderToStaticMarkup(<WebmailText text={cached!.text} rich={cached!.rich}/>);
  expect(html).toContain('<p>Summary <strong>for project</strong></p>');
  expect(html).toContain('href="'+link+'"');
  expect(html).toContain('https://example.test/disguised');
  expect(html).not.toContain('href="https://example.test/disguised"');
  expect(html).toContain('rel="noopener noreferrer"');
  expect(html).toContain('>github.com</bdi>');
  expect(html).toContain('<th>Status</th><td>Checked</td>');
  expect(html.match(/<img /g)).toHaveLength(2);
  expect(html).toContain('src="data:image/webp;base64,');
  expect(html).toContain('Unavailable');
  expect(html).not.toMatch(/<script|<form|src="https:/);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

it('rejects a changed mailbox document or a different message before extracting anchors',async()=>{
 const {page,snapshot,body,call}=await setup('gmail');
 expect((await preparedWebmailBody(page,snapshot,'gmail',{...body,subject:'Different'})).rich).toBeUndefined();
 expect((await preparedWebmailBody(page,snapshot,'gmail',{...body,text:'Later version'})).rich).toBeUndefined();
 expect((await preparedWebmailBody(page,snapshot,'qq',body)).rich).toBeUndefined();
 page.accept({kind:'source.navigation',documentId:'replacement',url:snapshot.url});
 expect((await preparedWebmailBody(page,snapshot,'gmail',body)).rich).toBeUndefined();
 expect(call).not.toHaveBeenCalled();
 page.dispose();
});

it('keeps the original text eligible for upgrade after a stale or unavailable anchor lookup',async()=>{
 const {page,snapshot,body,call,collector}=await setup('gmail');
 collector.revision++;
 expect(await preparedWebmailBody(page,snapshot,'gmail',body)).toEqual(body);
 collector.revision--;
 call.mockRejectedValueOnce(Error('source unavailable'));
 expect(await preparedWebmailBody(page,snapshot,'gmail',body)).toEqual(body);
 const recovered=await preparedWebmailBody(page,snapshot,'gmail',body);
 expect(JSON.stringify(recovered.rich)).toContain(link);
 page.dispose();
});

it('treats untrusted markup, active images, oversized and deep structures as plain text',()=>{
 let deep:unknown='data';
 for(let i=0;i<35;i++)deep={kind:'div',children:[deep]};
 for(const rich of [
  [deep],Array(2501).fill('a'),['a'.repeat(100001)],['  '],[{kind:'p',children:[]}],
  [{kind:'script',children:['bad']}],[{kind:'img',children:[]}],
  [{kind:'image',alt:'alt',data:'https://tracker.test/img'}],
  [{kind:'image',alt:'alt',data:'data:image/svg+xml;base64,AAAA'}],
  [{kind:'p',onclick:'bad',children:['label']}],[{kind:'link',href:'javascript:alert(1)',children:['link']}],
 ]){
  expect(isWebmailPresentation(rich)).toBe(false);
  expect(renderToStaticMarkup(<WebmailText text="Plain" rich={rich as WebmailBody['rich']}/>)).toContain('>Plain</p>');
 }
});

it('rejects provider redirects, downloads, credentials and ambiguous link targets',()=>{
 for(const url of ['http://example.test/', 'https://user:pass@example.test/', 'https://127.0.0.1/private',
  'https://example.test/\u202eabc','https://example.test/%252F','https://example.test/reset/abc',
  'https://example.test/a?sig=abc','https://mail.google.com/mail/u/1','https://example.test/#login',
  'https://www.google.com/url?q=https://example.test','https://mail.qq.com/attachment',
  'https://example.test/security/%76erify/1234','https://example.test/%0a','https://example.test/%5c',
  'https://accounts.example.test/somepath','https://example.test/invite/somepath',
 ])expect(savedWebmailLink(url)).toBeUndefined();
 expect(savedWebmailLink(link)).toBe(link);
 expect(savedWebmailLink('https://example.test')).toBe('https://example.test/');
});

it('preserves the real action button and card without tracking parameters or remote CSS',async()=>{
 const {page,snapshot,body,collector}=await setup('gmail');
 const nodes=snapshot.nodes.find(n=>n.id===6)!.children!;
 const anchor=nodes.find(n=>n.id===9)!;
 anchor.style={'background-color':'rgb(31, 136, 61)','border-top-left-radius':'6px','font-weight':'600','padding-top':'8px','display':'inline-block',color:'white',position:'fixed','background-image':'url(https://example.test/tracking)'};
 nodes.find(n=>n.id===11)!.style={'border-top-width':'1px','border-top-style':'solid','border-top-color':'#d0d7de','max-width':'600px'};
 const logo=nodes.find(n=>n.id===16)!;
 logo.resourceUrl+='#untrusted-fragment';
 const a=collector.node(9) as {href:string};
 a.href=link+'?campaign=mail&identifier=private';
 const rendered=await preparedWebmailBody(page,snapshot,'gmail',body);
 const html=renderToStaticMarkup(<WebmailText text={rendered.text} rich={rendered.rich}/>);
 expect(html).toContain('href="'+link+'"');
 expect(html).toContain('background-color:rgb(31, 136, 61)');
 expect(html).toContain('border-top-width:1px');
 expect(html).toContain('max-width:600px');
 expect(html).not.toMatch(/fixed|tracking|private|campaign|fragment/);
 expect(html.match(/<img /g)).toHaveLength(2);
 expect(isWebmailPresentation([{kind:'div',layout:{position:'absolute'},children:['x']}])).toBe(false);
 expect(isWebmailPresentation([{kind:'div',layout:{color:'url(https://example.test/)'},children:['x']}])).toBe(false);
 page.dispose();
});

it('keeps a nested Gmail notification card, action link and data table inside the presentation limits',async()=>{
 const {page,snapshot}=await setup('gmail');
 try{
  const root=snapshot.nodes.find(n=>n.id===6)!;
  const button=root.children!.find(n=>n.id===9)!;
  button.style={'background-color':'#1f883d',color:'white',display:'inline-block'};
  const table=root.children!.find(n=>n.id===11)!;
  // Notification emails stack single-column layout tables around real data.
  // Nine levels of table/tbody/tr/td alone exceed the 28-level archive limit.
  let id=100;
  let content:ChromeNode[]=[button,table];
  for(let i=0;i<9;i++){
   const rows:ChromeNode[]=[{id:id++,tag:'tr',children:[
    {id:id++,tag:'td',style:{'padding-top':'4px'},children:content},
   ]}];
   if(i===4)rows.unshift({id:id++,tag:'tr',children:[{id:id++,tag:'td',text:'Build failed'}]});
   content=[{id:id++,tag:'table',style:i===8?
    {'border-top-style':'solid','border-top-width':'1px','max-width':'600px'}:{width:'100%'},
    children:[{id:id++,tag:'tbody',children:rows}]}];
  }
  root.children=content;
  const body=readWebmailDocument('gmail',snapshot).message!;
  const saved=await preparedWebmailBody(page,snapshot,'gmail',body);
  expect(isWebmailPresentation(saved.rich)).toBe(true);
  const html=renderToStaticMarkup(<WebmailText text={saved.text} rich={saved.rich}/>);
  expect(html).toContain('border-top-style:solid');
  expect(html).toContain('max-width:600px');
  expect(html).toContain('padding-top:4px');
  expect(html).toContain('Build failed');
  const action=html.match(/<a [^>]+>View workflow run/)?.[0];
  expect(action).toContain('href="'+link+'"');
  expect(action).toContain('background-color:#1f883d');
  expect(html.match(/<table\b/g)).toHaveLength(1);
  expect(html).toContain('<th>Status</th><td>Checked</td>');
 }finally{page.dispose();}
});
