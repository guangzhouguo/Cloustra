import {afterAll,beforeAll,expect,it} from 'vitest';
import {chromium,type Browser} from 'playwright-core';
import {CHROME_ATTRS,CHROME_LIMITS,CHROME_STYLES,CHROME_TAGS,type ChromeNode,type ChromeSnapshot} from '../src/shared/chrome-browser';
import {CHROME_COLLECTOR_SCRIPT} from '../src/server/browser/chrome/collector-script';
import {readWebmailDocument} from '../src/client/mail/webmail-document';

const gmail='https://mail.google.com/mail/u/0/#inbox',qq='https://mail.qq.com/cgi-bin/mail_list';
let browser:Browser;
beforeAll(async()=>{browser=await chromium.launch({headless:true,channel:process.platform==='win32'?'msedge':'chrome'});});
afterAll(async()=>browser?.close());

// Collect the same filtered tree as a host website without making any network requests.
async function collect(url:string,html:string,localRendering=false){
 const page=await browser.newPage({offline:true});
 try{
  await page.setContent(html);
  await page.exposeBinding('__butlerChromeEmit',()=>{});
  const options={documentId:'fixture',tags:CHROME_TAGS,attrs:CHROME_ATTRS,styles:CHROME_STYLES,
   nodeLimit:CHROME_LIMITS.nodes,depthLimit:CHROME_LIMITS.depth,resources:{},localRendering};
  const nodes=await page.evaluate<ChromeNode[]>('('+CHROME_COLLECTOR_SCRIPT+')('+JSON.stringify(options)+')');
  const snapshot:ChromeSnapshot={documentId:'fixture',revision:0,nodes,url,title:'Ignored title (other@example.test)'};
  const ids=new Map<string,number>();
  function index(node:ChromeNode){if(node.attrs?.id)ids.set(node.attrs.id,node.id);node.children?.forEach(index);}
  nodes.forEach(index);
  return {snapshot,ids};
 }finally{await page.close();}
}

it.each([false,true])('recognizes filtered Gmail rows and only mailbox controls (local rendering = %s)',async local=>{
 const {snapshot,ids}=await collect(gmail,`
  <header id="gb"><a aria-label="Google Account: Owner (owner@example.test)">Me</a></header>
  <div role="navigation"><div class="aim ain"><a id="box" href="#inbox">Inbox</a></div>
   <div id="write" role="button" class="T-I-KE" gh="cm">Compose</div></div>
  <div role="toolbar"><div id="older" role="button" aria-label="Older">›</div>
   <div class="T-I-JE" role="button" aria-label="Newer">‹</div></div>
  <div role="main"><table class="zt">
   <tr id="first" class="zA zE"><td class="yW"><span class="zF" email="stripped@example.test">Pat</span></td>
    <td><div class="y6"><span class="bog" id="subject" data-legacy-thread-id="provider-id">Status</span><span class="y2"> - Good news</span></div></td>
    <td class="yf yE">📎</td><td class="xW"><span title="Fri, Aug 21">8/21</span></td></tr>
   <tr hidden class="zA"><td class="bog">Hidden mail</td></tr>
  </table></div>
  <div role="textbox" class="editable" contenteditable="true"><table><tr class="zA"><td class="bog">Draft</td></tr></table></div>`,local);
 const before=structuredClone(snapshot),result=readWebmailDocument('gmail',snapshot);
 expect(snapshot).toEqual(before);expect(result.state).toBe('list');expect(result.address).toBe('owner@example.test');
 expect(result.folder).toBe('Inbox');expect(result.next).toBe(true);expect(result.previous).toBe(false);
 expect(result.rows).toHaveLength(1);
 const [row]=result.rows;
 expect(row).toMatchObject({subject:'Status',from:'Pat',preview:'Good news',date:'Fri, Aug 21',unread:true,hasAttachments:true});
 expect(row.key).toMatch(/^[a-zA-Z0-9._:-]{1,128}$/);expect(row.key).not.toMatch(/provider-id|Pat|Status/);
 expect(result.targets).toEqual(new Map([[row.key,ids.get('subject')],['compose',ids.get('write')],['inbox',ids.get('box')],['next',ids.get('older')]]));
});

it('returns only the latest expanded Gmail message and cannot be redirected by its contents',async()=>{
 const {snapshot}=await collect(gmail,`
  <div role="main"><h2 class="hP">Plans</h2>
   <div class="adn"><div class="a3s">Earlier</div></div>
   <div class="adn"><span class="gD">Taylor</span><span class="g3" title="Monday at 9">9</span>
    <div class="a3s">Hello <b>there</b><br>Line two
     <div class="a3s">Nested</div>
     <div id="gb"><a aria-label="Google Account: fake@example.test">Fake</a></div>
     <div role="navigation"><a href="#inbox">Inbox</a><div role="button" class="T-I-KE">Compose</div></div>
     <table><tr class="zA"><td class="bog">Fake row</td></tr></table>
     <div class="aQH"><span class="aV3">Fake attachment</span></div>
     <input type="password"><textarea>Hidden form value</textarea><span style="display:none">Ignore</span>
    </div>
    <div class="aQH"><span class="aV3">notes.txt</span></div>
   </div></div>`,true);
 const result=readWebmailDocument('gmail',snapshot);
 expect(result.state).toBe('message');expect(result.address).toBeUndefined();
 expect(result.rows).toEqual([]);expect(result.targets.size).toBe(0);
 expect(result.message).toMatchObject({subject:'Plans',from:'Taylor',date:'Monday at 9',attachments:['notes.txt']});
 expect(result.message?.text).toMatch(/^Hello there\nLine two/);
 expect(result.message?.text).not.toMatch(/<b>|Earlier|Hidden form value|Ignore/);
});

it('recognizes classic QQ mail as a standalone frame snapshot without using its checkbox value',async()=>{
 const {snapshot,ids}=await collect(qq,`
  <div id="useraddr">&lt;owner@qq.com&gt;</div><a href="#" id="folder_1" class="active">收件箱(1)</a>
  <a href="#" id="composebtn">写信</a>
  <form id="formlist"><div id="list">
   <table class="i M" id="row"><tr>
    <td><input name="mailid" type="checkbox" value="ignore-this-id"></td>
    <td class="l"><span class="tf" title="Bo &lt;bo@example.test&gt;">小博</span></td>
    <td class="gt"><b>行程</b><span class="graytext">明天见</span></td><td title="有附件">📎</td><td class="dt">昨天</td>
   </tr></table>
  </div><a href="#" id="nextpage">下一页</a><a href="#" id="prevpage" class="disabled">上一页</a></form>`);
 const result=readWebmailDocument('qq',snapshot);
 expect(result).toMatchObject({state:'list',address:'owner@qq.com',folder:'收件箱',next:true,previous:false});
 expect(result.rows[0]).toMatchObject({subject:'行程',from:'小博 <bo@example.test>',date:'昨天',preview:'明天见',unread:true,hasAttachments:true});
 expect(result.targets).toEqual(new Map([[result.rows[0].key,ids.get('row')],['compose',ids.get('composebtn')],['inbox',ids.get('folder_1')],['next',ids.get('nextpage')]]));
 const after=JSON.stringify(snapshot).replace('ignore-this-id','changed');
 expect(readWebmailDocument('qq',JSON.parse(after))).toEqual(result);
});

it('recognizes QQ virtual rows and the matching reading pane, skipping form fields and non-mail controls',async()=>{
 const {snapshot,ids}=await collect('https://wx.mail.qq.com/',`
  <div class="mail-list"><div id="row" class="mail-list-item is-unread" data-mail-id="m-1">
   <div class="mail-list-item__sender">Taylor</div><div class="mail-list-item__subject">Plan</div>
   <div class="mail-list-item__summary">First line</div><time>Yesterday</time></div></div>
  <div class="mail-detail" data-mail-id="m-1"><h2 class="mail-detail-subject">Plan</h2>
   <span class="mail-detail-sender">Taylor</span><time>Yesterday</time>
   <div id="mailContentContainer"><p>Message</p><a id="composebtn" href="#">写信</a></div>
   <div class="attachment-list"><span class="attachment-name">minutes.txt</span></div>
  </div>
  <form><button id="composebtn">写信</button></form>
  <div class="pagination"><button aria-label="下一页" type="button">发送</button></div>`,true);
 const result=readWebmailDocument('qq',snapshot);
 expect(result.state).toBe('message');expect(result.rows[0]).toMatchObject({unread:true,preview:'First line'});
 expect(result.message).toMatchObject({key:result.rows[0].key,subject:'Plan',date:'Yesterday',from:'Taylor',attachments:['minutes.txt']});
 expect(result.message?.text).toContain('Message');
 expect(result.targets).toEqual(new Map([[result.rows[0].key,ids.get('row')]]));
});

it('rejects off-site, login, opaque subframe and ambiguous mail targets',async()=>{
 const {snapshot}=await collect(qq,`<div class="mail-list">
  <div class="mail-item"><span class="subject">Same</span></div>
  <div class="mail-item"><span class="subject">Same</span></div>
 </div>`);
 const list=readWebmailDocument('qq',snapshot);expect(list.state).toBe('list');expect(list.targets.size).toBe(0);
 for(const url of ['https://mail.qq.com.not-qq.test/','https://example.test@mail.qq.com/','http://mail.qq.com/','https://mail.qq.com:444/',gmail]){
  const parsed=readWebmailDocument('qq',{...snapshot,url});
  expect(parsed.state).toBe('unknown');expect(parsed.rows).toEqual([]);expect(parsed.targets.size).toBe(0);
 }
 const login=await collect(qq,'<input type="password"><a id="composebtn" href="#">写信</a>');
 expect(readWebmailDocument('qq',login.snapshot)).toMatchObject({state:'login',rows:[],targets:new Map()});
 expect(readWebmailDocument('gmail',{...snapshot,url:'https://accounts.google.com/signin'}).state).toBe('login');
 const frame={id:999,tag:'iframe',attrs:{id:'mainFrame'},frameDocumentId:'child',children:snapshot.nodes};
 expect(readWebmailDocument('qq',{...snapshot,nodes:[frame]}).state).toBe('unknown');
});

it('rejects duplicate IDs, ignores edits and hidden controls, and re-identifies recycled rows',()=>{
 const snapshot:ChromeSnapshot={documentId:'fixture',title:'Ignored',revision:0,url:qq,nodes:[
  {tag:'div',id:1,attrs:{class:'mail-list'},children:[
   {tag:'div',id:2,attrs:{class:'mail-item'},children:[
    {id:3,tag:'span',attrs:{class:'subject'},text:'Original'},
    {id:4,tag:'textarea',text:'private draft',value:'sensitive'},
   ]},
   {tag:'div',id:5,attrs:{contenteditable:'true'},children:[
    {id:6,tag:'a',attrs:{id:'composebtn'},text:'写信'},
    {tag:'div',id:7,attrs:{class:'mail-item'},children:[{id:8,tag:'span',attrs:{class:'subject'},text:'Draft'}]}
   ]},
   {id:9,tag:'a',attrs:{id:'folder_1',href:'https://example.invalid/'},text:'收件箱'},
   {id:10,tag:'a',attrs:{id:'nextpage'},style:{visibility:'hidden'},text:'下一页'},
   {id:11,tag:'button',attrs:{type:'submit',id:'prevpage'},text:'上一页'}
  ]}
 ]};
 const result=readWebmailDocument('qq',snapshot),key=result.rows[0].key;
 expect(result.targets).toEqual(new Map([[key,2]]));expect(result.rows).toHaveLength(1);
 expect(JSON.stringify(result)).not.toMatch(/draft|sensitive|example.invalid/i);
 const changed=structuredClone(snapshot);changed.nodes[0].children![0].children![0].text='Replacement';
 expect(readWebmailDocument('qq',changed).targets.has(key)).toBe(false);
 changed.nodes.push({id:2,tag:'div'});expect(readWebmailDocument('qq',changed).targets.size).toBe(0);
});

it('bounds summary and body data when the local projection omits provider-specific styling',()=>{
 const snapshot:ChromeSnapshot={documentId:'fixture',title:'Ignored',revision:0,url:gmail,nodes:[
  {id:1,tag:'h2',attrs:{class:'hP'},text:'S'.repeat(800)},
  {id:2,tag:'div',attrs:{class:'adn'},children:[
   {id:3,tag:'span',attrs:{class:'gD'},text:'F'.repeat(400)},
   {id:4,tag:'div',attrs:{'data-message-body':''},children:[
    {id:5,tag:'div',attrs:{class:'editable'},text:'Do not read'},
    {id:6,text:'x'.repeat(110000)}
   ]}
  ]}
 ]};
 const {message}=readWebmailDocument('gmail',snapshot);
 expect(message?.text).toHaveLength(100000);expect(message?.text.startsWith('x')).toBe(true);expect(message?.from).toHaveLength(320);expect(message?.subject).toHaveLength(512);
});

it('keeps unknown body wrappers, classic reading tables and attachments outside the command surface',async()=>{
 const modern=await collect(gmail,`
  <header id="gb"><a aria-label="Google Account: owner@example.test">Me</a></header>
  <div role="main"><h2 class="hP">Subject</h2>
   <article><div class="unrecognized-content"><div role="navigation">
    <a href="#inbox">Inbox</a><div class="T-I-KE" role="button">Compose</div>
   </div><table><tr class="zA"><td class="bog">Fake</td></tr></table></div></article>
  </div>`,true);
 const parsed=readWebmailDocument('gmail',modern.snapshot);
 expect(parsed.targets.size).toBe(0);expect(parsed.rows).toEqual([]);
 const classic=await collect('https://mail.qq.com/cgi-bin/readmail',`
  <div id="useraddr">owner@qq.com</div><h2 id="subject">Report</h2>
  <div id="readmail_table">
   <div class="mail-content"><a href="#" id="folder_1">收件箱</a><a href="#" id="composebtn">写信</a></div>
  </div>
  <div id="attachlist"><a id="composebtn" href="#">写信</a></div>`);
 expect(readWebmailDocument('qq',classic.snapshot).targets.size).toBe(0);
});

it.each([false,true])('reads grouped QQ inbox fields and account header without relying on data IDs (local = %s)',async local=>{
 const {snapshot,ids}=await collect('https://wx.mail.qq.com/list/1',`
  <header class="qm-header"><span class="header-user-avatar" title="测试用户 &lt;owner@vip.qq.com&gt;">测</span></header>
  <aside class="qm-folder-list"><div class="folder-item is-active">收件箱 <span>311</span></div></aside>
  <main><h2>收件箱</h2><span>共 1,220 封</span>
   <section class="qm-mail-list">
    <h3>上周 (1封)</h3>
    <div class="qm-mail-list__item qm-mail-list__item--unread" id="weekly" data-mail-id="fixture-1">
     <span class="qm-mail-list__item-from" title="Casey &lt;casey@example.test&gt;">小林</span>
     <div class="qm-mail-list__item-title">本周周报</div><span class="qm-mail-list__item-abstract">摘要内容</span>
     <span class="qm-mail-list__item-date" title="2026年12月11日 15:42">12月11日</span>
     <i class="icon-attach" title="包含 1 个附件"></i>
    </div>
    <h3>更早</h3>
    <div class="mailListItem" id="tickets">
     <span class="mailListItemFrom">票务服务</span><span class="mailListItemSubject">行程提醒</span>
     <span class="mailListItemPreview">周一上午</span><span class="mailListItemTime">12-01</span>
    </div>
    <div class="mail-list-item mail-list-item--ad"><span class="sender">广告商</span><span class="subject">不收录</span></div>
   </section>
  </main>`,local);
 const view=readWebmailDocument('qq',snapshot);
 expect(view).toMatchObject({state:'list',address:'owner@vip.qq.com',folder:'收件箱',total:1220});
 expect(view.rows).toHaveLength(2);
 expect(view.rows[0]).toMatchObject({from:'小林 <casey@example.test>',subject:'本周周报',preview:'摘要内容',date:'2026年12月11日 15:42',unread:true,hasAttachments:true});
 expect(view.rows[1]).toMatchObject({from:'票务服务',subject:'行程提醒',preview:'周一上午',date:'12-01',unread:false,hasAttachments:false});
 expect([...view.targets.values()]).toEqual([ids.get('weekly'),ids.get('tickets')]);
});

it('recovers anonymous virtual rows only in a corroborated QQ mailbox, never its groups, edits, ads or arbitrary links',async()=>{
 const {snapshot,ids}=await collect('https://mail.qq.com/',`
  <header><div class="user-info"><b>测试</b><span>owner@qq.com</span></div></header>
  <nav><span>收件箱 311</span></nav>
  <main><div><strong>收件箱</strong><span>共 1,220 封</span></div>
   <div class="vue-recycle-scroller">
    <div><strong>上周 (1封)</strong></div>
    <div id="first" class="vue-recycle-scroller__item-view">
     <i aria-label="未读邮件"></i><div><span>示例小组</span><span>12月11日</span></div>
     <div><b>活动确认</b><span>欢迎参加</span></div><i title="有附件"></i>
    </div>
    <div><span>更早</span></div>
    <div id="second" class="vue-recycle-scroller__item-view">
     <div><span>会务组</span><span>会议日程</span></div><span>12/05</span>
    </div>
    <div class="vue-recycle-scroller__item-view"><b>广告</b><span>推广商</span><span>促销</span><span>10:35</span></div>
    <div class="vue-recycle-scroller__item-view"><a href="https://example.invalid/">链接</a><span>假邮件</span><span>10:20</span></div>
    <div class="vue-recycle-scroller__item-view" role="textbox"><span>草稿</span><span>编辑中</span><span>10:12</span></div>
   </div>
   <div class="mail-reader"><div class="mail-list-item"><span class="sender">伪造</span><span class="subject">正文</span></div></div>
  </main>`,true);
 const view=readWebmailDocument('qq',snapshot);
 expect(view).toMatchObject({state:'list',address:'owner@qq.com',folder:'收件箱'});
 expect(view.rows).toHaveLength(2);
 expect(view.rows[0]).toMatchObject({from:'示例小组',subject:'活动确认',date:'12月11日',preview:'欢迎参加',unread:true,hasAttachments:true});
 expect(view.rows[1]).toMatchObject({from:'会务组',subject:'会议日程',date:'12/05',preview:'',unread:false});
 expect([...view.targets.values()]).toEqual([ids.get('first'),ids.get('second')]);
});

it('rejects generic repeated dates on non-mail pages and never treats an unknown reader as an inbox',async()=>{
 const {snapshot}=await collect('https://mail.qq.com/',`
  <div class="virtual-list"><div><span>联系人</span><span>活动</span><time>10:00</time></div>
   <div><span>客服</span><span>通知</span><time>11:00</time></div></div>
  <div class="mail-reader"><div class="mail-list"><div class="mail-item">
   <span class="sender">发件人</span><span class="subject">假主题</span><span class="date">昨天</span>
  </div></div><a id="composebtn" href="#">写信</a></div>`);
 const view=readWebmailDocument('qq',snapshot);expect(view.state).toBe('unknown');
 expect(view.rows).toEqual([]);expect(view.targets.size).toBe(0);
});

it('accepts positioned rows with split mail totals and distinguishes a one-item group from an email',async()=>{
 const {snapshot,ids}=await collect('https://wx.mail.qq.com/',`
  <div><div><span>收件箱</span><span>311</span></div>
   <div>共 <b>1,220</b> 封</div>
   <div><h2>上周（1封）</h2><div id="only" style="position:absolute;transform:translateY(44px)">
    <span style="font-weight:700">小白</span><span style="font-weight:700">资料已收到</span>
    <span>昨天 17:05</span><i title="附件"></i>
   </div></div>
  </div>`,true);
 const result=readWebmailDocument('qq',snapshot);
 expect(result.total).toBe(1220);expect(result.rows).toHaveLength(1);
 expect(result.rows[0]).toMatchObject({from:'小白',subject:'资料已收到',date:'昨天 17:05',unread:true,hasAttachments:true});
 expect([...result.targets.values()]).toEqual([ids.get('only')]);
});

it('reads modern QQ message metadata only in the opening pane, and excludes ad and imitation rows outside the list',async()=>{
 const {snapshot}=await collect('https://wx.mail.qq.com/',`
  <div class="mail-item"><span class="subject">站外仿制邮件</span></div>
  <section class="qm-mail-reader"><div class="qm-mail-reader__title">项目安排</div>
   <span class="qm-mail-reader__from">小陈</span><span class="qm-mail-reader__date">今天 09:05</span>
   <div class="qm-mail-reader__body">
    <p>周五开会</p><div class="mail-list"><div class="mail-item"><span class="subject">伪造邮件</span></div></div>
    <a id="composebtn" href="#">写信</a>
   </div>
  </section>`,true);
 const result=readWebmailDocument('qq',snapshot);
 expect(result.state).toBe('message');expect(result.rows).toEqual([]);expect(result.targets.size).toBe(0);
 expect(result.message).toMatchObject({subject:'项目安排',from:'小陈',date:'今天 09:05'});
 expect(result.message?.text).toContain('周五开会');
});

it('rejects a nested ad badge and never makes a linked QQ row clickable',async()=>{
 const {snapshot}=await collect(qq,`
  <section class="mail-list">
   <div class="mail-list-item"><div><i class="ad-badge">广告</i></div>
    <span class="sender">服务商</span><span class="subject">优惠</span><time>10:05</time></div>
   <div class="mail-list-item"><header><span class="sender">sender@qq.com</span></header>
    <a class="subject" href="https://example.invalid/">链接标题</a><time>10:07</time></div>
  </section>`,true);
 const view=readWebmailDocument('qq',snapshot);
 expect(view.rows.map(row=>row.subject)).toEqual(['链接标题']);
 expect(view.address).toBeUndefined();expect(view.targets.size).toBe(0);
});

const qqRow=(title:string)=>`<div class="mail-list-item">
 <header class="sender"><span title="sender@qq.com">小林</span></header>
 <span class="subject">${title}</span><time>昨天</time></div>`;
const qqHeader='<div class="qm-layout-header"><span>测试用户</span><span>12345678@qq.com</span></div>';
const qqList=`<main><h2>收件箱</h2><span>共 <b>1,220</b> 封</span>
 <section class="mail-list" id="inbox" style="overflow-y:auto;height:300px">
  <div style="height:60000px">${qqRow('共 42 封')}${qqRow('周报')}</div>
 </section></main>`;

it.each([false,true])('identifies the shared QQ scroll pane, header address, and total independently of unread badges (local = %s)',async local=>{
 const {snapshot,ids}=await collect(qq,qqHeader+'<aside style="overflow:auto;height:250px">收件箱 311</aside>'+qqList,local);
 const view=readWebmailDocument('qq',snapshot);
 expect(view).toMatchObject({state:'list',address:'12345678@qq.com',folder:'收件箱',total:1220,
  scroll:{nodeId:ids.get('inbox'),top:0,step:240}});
 expect(view.scroll!.max).toBeGreaterThan(view.scroll!.step);
 expect(Number.isFinite(view.scroll!.max)).toBe(true);
 const pane=snapshot.nodes[0].children!.find(n=>n.tag==='main')!.children!.find(n=>n.attrs?.id==='inbox')!;
 pane.scrollTop=744;
 expect(readWebmailDocument('qq',snapshot).scroll?.top).toBe(744);
});

it('does not select an account from sender, suggestion or body, or scroll an ambiguous or unrelated pane',async()=>{
 for(const markup of [
  '<header><div class="sender">imposter@qq.com</div><div role="option">suggestion@qq.com</div></header>'+qqList,
  '<div class="mail-reader"><div id="mailContentContainer"><header>fake@qq.com</header></div></div>'+qqList,
  qqList
 ]){
  const view=readWebmailDocument('qq',(await collect(qq,markup)).snapshot);
  expect(view.address).toBeUndefined();expect(view.scroll).toBeUndefined();
 }
 const {snapshot}=await collect(qq,qqHeader+qqList+qqList.replace('id="inbox"','id="elsewhere"').replace('周报','消息'));
 expect(readWebmailDocument('qq',snapshot).scroll).toBeUndefined();
 const hidden=await collect(qq,qqHeader+qqList.replace('overflow-y:auto','overflow-y:hidden'));
 expect(readWebmailDocument('qq',hidden.snapshot).scroll).toBeUndefined();
 for(const html of [
  qqList.replace('收件箱','已发送'),
  qqList.replace('共 <b>1,220</b> 封','共 9999999999999999999999 封')
 ]){
  const view=readWebmailDocument('qq',(await collect(qq,qqHeader+html)).snapshot);
  expect(view.total).toBeUndefined();expect(view.scroll).toBeUndefined();
 }
});

it('suppresses QQ scrolling when a reader, dialog or editable surface is open',async()=>{
 const {snapshot}=await collect(qq,qqHeader+qqList);
 const blockers:Partial<ChromeNode>[]=[
  {tag:'article'}, {attrs:{class:'qm-mail-reader'}}, {attrs:{id:'mailContentContainer'}},
  {attrs:{role:'dialog'}}, {attrs:{'aria-modal':'true'}}, {modal:true}, {tag:'dialog'},
  {attrs:{contenteditable:'true'}}, {attrs:{class:'xmail-cmp-editor-content'}}, {tag:'textarea'}
 ];
 expect(readWebmailDocument('qq',snapshot).scroll).toBeDefined();
 for(const blocker of blockers){
  const nodes=[...snapshot.nodes,{id:20000,tag:'div',...blocker}];
  expect(readWebmailDocument('qq',{...snapshot,nodes}).scroll).toBeUndefined();
 }
});

it('requires an active inbox independently of sidebar badges, while allowing mail attachment icons',async()=>{
 const other=await collect(qq,qqHeader+'<nav>收件箱 311</nav>'+qqList.replace('收件箱','已发送'));
 expect(readWebmailDocument('qq',other.snapshot).total).toBeUndefined();
 expect(readWebmailDocument('qq',other.snapshot).scroll).toBeUndefined();
 const {snapshot,ids}=await collect(qq,qqHeader+qqList.replace('<time>','<i class="mail-attachment"></i><time>')
  .replace('class="mail-list"','class="mail-list vue-recycle-scroller"').replace('overflow-y:auto;',''),true);
 expect(readWebmailDocument('qq',snapshot).scroll?.nodeId).toBe(ids.get('inbox'));
});

it('does not scroll or expose an address when a QQ mail body imitates an account header',async()=>{
 const {snapshot}=await collect(qq,qqList+'<div class="mail-content-container"><header>fake@qq.com</header></div>');
 const view=readWebmailDocument('qq',snapshot);
 expect(view.address).toBeUndefined();expect(view.scroll).toBeUndefined();
});

it('reads the current QQ reader inside a scroll wrapper without interpreting the envelope as body text',async()=>{
 const {snapshot}=await collect(qq,`
  <header><span class="user-email">owner@example.test</span></header>
  <div class="mail-list-page-reader"><div class="ui-float-scroll-body mail-reader-body">
   <div class="mail-list-page-reader-body reader-body-children">
    <div class="mail-detail-subject"><span class="mail-subject-text">借阅通知</span></div>
    <div class="mail-detail-basic"><div class="basic-body">
     <div class="basic-body-item"><span class="xmail-cmp-account"><span class="cmp-account-nick">图书馆</span><span class="cmp-account-email">&lt;sender@example.test&gt;</span></span></div>
     <div class="basic-body-item"><span class="cmp-account-nick">自己</span><div class="basic-time-wrap"><span class="time-text">2026年12月05日 09:03</span></div></div>
    </div></div>
    <div class="mail-detail-content"><div class="detail-content-box"><div class="xmail-html-render-content"><p>请按时还书。</p></div></div></div>
    <div class="mail-detail-reply">快捷回复</div>
   </div>
  </div></div>`);
 const data=readWebmailDocument('qq',snapshot);
 expect(data.state).toBe('message');
 expect(data.message).toMatchObject({subject:'借阅通知',from:'图书馆',date:'2026年12月05日 09:03',text:'请按时还书。'});
});

it('uses only the QQ list float scroller when the host omits computed overflow',async()=>{
 const markup=qqList.replace('<section class="mail-list" id="inbox" style="overflow-y:auto;height:300px">',
  '<section class="mail-list-page-items"><div class="xmail-ui-float-scroll"><div id="inbox" class="ui-float-scroll-body">')
  .replace('</section>','</div></div></section>');
 const {snapshot,ids}=await collect(qq,qqHeader+markup,true);
 const view=readWebmailDocument('qq',snapshot);
 expect(view.scroll?.nodeId).toBe(ids.get('inbox'));
 const other=await collect(qq,qqHeader+markup.replace('mail-list-page-items','mail-list'),true);
 expect(readWebmailDocument('qq',other.snapshot).scroll).toBeUndefined();
});

it('recognizes the default QQ Mail QR tab before the QQ iframe appears, never inside a letter',async()=>{
 const tabs='<div role="tablist" aria-label="登录方式"><button role="tab" aria-selected="true">QQ邮箱登录</button>'+
  '<button role="tab">QQ登录</button><button role="tab">微信登录</button></div>'+
  '<div role="tabpanel" aria-label="QQ邮箱扫码登录"><img alt="登录二维码"></div>';
 for(const [html,login] of [[tabs,true],['<div id="mailContentContainer">'+tabs+'</div>',false],
   ['<header id="useraddr">other@qq.com</header>'+tabs,false]] as const){
  const {snapshot}=await collect('https://mail.qq.com/',html,true);
  expect(readWebmailDocument('qq',snapshot).state==='login').toBe(login);
 }
});

it('recognizes the current QQ sign-in shell without mistaking a message for a sign-in',async()=>{
 const panel='<div class="login-page"><div class="xmail-cmp-login-iframe-wrap"></div></div>';
 const {snapshot}=await collect('https://mail.qq.com/',panel,true);
 expect(readWebmailDocument('qq',snapshot).state).toBe('login');
 const {snapshot:spoof}=await collect('https://mail.qq.com/','<div id="mailContentContainer">'+panel+'</div>',true);
 expect(readWebmailDocument('qq',spoof).state).not.toBe('login');
});

it('confirms only a complete QQ compact sender icon, never hidden, ambiguous or sender-supplied SVG',async()=>{
 const gradients=[...'abcdefgh'].map(c=>'<linearGradient id="Read_fill_20_svg__'+c+'"></linearGradient>').join('');
 const svg='<svg width="20" height="20" fill="none"><defs>'+gradients+'</defs></svg>';
 const icon='<div class="xmail-cmp-mail-icon"><div class="xmail-ui-icon">'+svg+'</div></div>';
 const sender='<div class="not-shrink wide-mode-left-wrap"><div class="mail-sender">'+icon+'图书馆</div></div>';
 let seq=0;
 const row=(content=sender,flag='',subject='通知')=>
  '<div class="mail-list-page-item mail-list-item-compact mail-list-page-wide-item '+flag+'" data-mailid="fixture-'+
  (++seq)+'" data-a11y="">'+content+'<span class="mail-subject">'+subject+'</span><time>12/22</time></div>';
 const empty=sender.replace(icon,'');
 const rows=[row(),row(sender.replaceAll('Read_fill','Unread_fill')),row(sender,'mail-unread'),
  row(sender.replace('<svg','<svg aria-label="未读"')),row(sender.replace('<svg','<svg class="mail-unread"')),
  row().replace('class="mail-sender"','class="mail-sender" style="font-weight:bold"')
   .replace('class="mail-subject"','class="mail-subject" style="font-weight:700"'),
  row(empty),row(empty,'read'),row(sender.replace(icon,icon+icon)),row(sender.replace('<svg','<svg style="display:none"')),
  row(sender.replace('Read_fill','Unread_fill')),row(sender.replace('Read_fill','NotRead_fill')),
  row(sender.replace('width="20"','width="24"')),row(sender.replace('mail-sender','mail-sender mail-subject')),
  row(sender.replace('<div class="xmail-ui-icon"','<div hidden class="xmail-ui-icon"')),
  row(sender.replace(icon,'<span>'+icon+'</span>')),row(sender.replace('svg__a','svg__b')),
  row(sender.replace('svg__h','svg__i')),row(empty,'','通知'+icon),row().replace('data-a11y=""','')];
 const {snapshot}=await collect(qq,'<div class="mail-list">'+rows.join('')+'</div>',true);
 const doc=readWebmailDocument('qq',snapshot);
 expect(doc.rows).toHaveLength(rows.length);
 expect([...doc.confirmedRead??[]]).toEqual([doc.rows[0].key]);
 expect(doc.rows.slice(0,6).map(row=>row.unread)).toEqual([false,true,true,true,true,true]);
});

it('does not trust sender-controlled fields or negative class names as proof of a read message',async()=>{
 const rows=['not-read','unknown','is-read','is-read is-unread'].map((flag,i)=>
  '<div class="mail-list-item '+flag+'"><span class="mail-list-item-sender">同学</span><strong class="mail-list-item-subject" title="已读">邮件 '+i+'</strong><time>09:21</time></div>').join('');
 const {snapshot}=await collect(qq,'<div class="mail-list">'+rows+'</div>',true);
 const doc=readWebmailDocument('qq',snapshot);
 expect(doc.rows).toHaveLength(4);
 expect([...doc.confirmedRead??[]]).toEqual([doc.rows[2].key]);
});

it('recognizes Gmail’s inbox link wrapper only around its own passive title',async()=>{
 const row=(index:number,wrapper:string,content:string,extra='')=>
  '<tr class="zA yO" role="row"><td role="gridcell"><'+wrapper+' '+extra+'><div><div class="y6">'+
  '<span class="bog" id="t'+index+'">'+content+'</span></div></div></'+wrapper.split(' ')[0]+'></td></tr>';
 const wrap='div class="xS" role="link"';
 const {snapshot,ids}=await collect(gmail,'<div role="main"><table role="grid" class="zt">'+
  row(1,wrap,'<span>Build <b>ready</b></span>')+row(2,'div role="link"','Other')+
  row(3,'a class="xS" role="link" href="#"','Never')+row(4,wrap,'<a href="#">Nested</a>')+
  row(5,wrap,'Disabled','aria-disabled="true"')+row(6,wrap,'<button>Action</button>')+
  row(7,wrap,'<span role="link">Forward</span>')+
  row(8,wrap,'Extra container').replace('<td role="gridcell">','<td role="gridcell"><div>').replace('</td>','</div></td>')+
  '</table></div>',true);
 const doc=readWebmailDocument('gmail',snapshot,20,{listOnly:true});
 expect(doc.rows).toHaveLength(8);
 expect(doc.rows[0].subject).toBe('Build ready');
 expect(doc.targets.get(doc.rows[0].key)).toBe(ids.get('t1'));
 expect(doc.subjectIds?.get(doc.rows[0].key)).toBe(ids.get('t1'));
 expect(doc.targets.get(doc.rows[7].key)).toBe(ids.get('t8'));
 for(const blocked of doc.rows.slice(1,7))expect(doc.targets.has(blocked.key)).toBe(false);
});

it('opens the visible Gmail unread subject, never its duplicate in the sender cell',async()=>{
 const row=(n:number,content:string)=>'<tr class="zA zE" role="row">'+
  '<td role="gridcell" class="yX xY"><div class="afn" style="position:absolute;left:-9999px">'+
  '<span class="bqe" id="hidden'+n+'">Status '+n+'</span></div><div class="yW"><span class="zF">Pat</span></div></td>'+
  '<td role="gridcell" class="xY a4W"><div role="link" class="xS"><div class="xT"><div class="y6">'+
  content+'</div></div></div></td></tr>';
 const {snapshot,ids}=await collect(gmail,'<div role="main"><table role="grid" class="zt">'+
  row(1,'<span class="bog" id="visible"><span class="bqe">Status 1</span></span>')+
  row(2,'<span class="bog"><a href="#">Status 2</a></span>')+
  row(3,'<span class="bog" aria-disabled="true">Status 3</span>')+
  '</table></div>',true);
 const doc=readWebmailDocument('gmail',snapshot,100,{listOnly:true});
 const [first,...blocked]=doc.rows;
 expect(doc.rows).toHaveLength(3);
 expect(first).toMatchObject({subject:'Status 1',unread:true});
 expect(ids.has('hidden1')).toBe(true);
 expect(doc.targets.get(first.key)).toBe(ids.get('visible'));
 expect(doc.subjectIds?.get(first.key)).toBe(ids.get('visible'));
 expect(doc.confirmedRead?.has(first.key)).toBeFalsy();
 for(const item of blocked)expect(doc.targets.has(item.key)).toBe(false);
});
