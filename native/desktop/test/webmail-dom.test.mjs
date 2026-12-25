import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {chromium} from 'playwright-core';
import {webmailDOM} from '../webmail-dom.mjs';

let browser;
before(async()=>{browser=await chromium.launch({headless:true,channel:process.platform==='win32'?'msedge':'chrome'});});
after(async()=>{await browser?.close();});

async function fixture(t,provider,html){
 const page=await browser.newPage({offline:true});
 t.after(()=>page.close());
 await page.setContent(html);
 await page.evaluate(()=>{
  window.clicks=[];
  for(const doc of [document,...Array.from(document.querySelectorAll('iframe'),f=>f.contentDocument)]){
   doc?.addEventListener('click',e=>{e.preventDefault();clicks.push(e.target.closest('[id]')?.id);},true);
  }
 });
 // Serialize the function exactly as the desktop's isolated-world invocation does.
 const invoke=(...args)=>page.evaluate(`(${webmailDOM.toString()})(...${JSON.stringify([provider,...args])})`);
 return {page,invoke,clicks:()=>page.evaluate(()=>clicks)};
}

test('Gmail reads the rendered threads, rechecks a recycled row and only uses mailbox controls',async t=>{
 const {page,invoke,clicks}=await fixture(t,'gmail',`
  <header id="gb"><a aria-label="Google Account: Owner (owner@example.test)">Me</a></header>
  <div role="navigation"><div class="aim ain"><a id="inbox" href="#inbox">Inbox</a></div>
   <div role="button" gh="cm" id="compose">Compose</div></div>
  <div gh="mtb"><div role="button" id="older" aria-label="Older">›</div>
   <div role="button" aria-disabled="true" data-tooltip="Newer">‹</div></div>
  <div role="main">
   <table><tr class="zA zE" id="thread">
    <td class="yW"><span class="zF" email="pat@example.test">Pat</span></td>
    <td><div class="y6"><span class="bog" data-legacy-thread-id="thread-id-001">Status</span><span class="y2"> - Good news</span></div></td>
    <td class="yf yE">📎</td><td class="xW"><span title="Fri, Aug 21">8/21</span></td>
   </tr></table>
   <div role="row" data-thread-id="second"><span class="yP" email="tom@example.test">Tom</span><span class="bog">Second</span></div>
   <div aria-hidden="true"><div role="row" data-thread-id="old"><span class="bog">Old</span></div></div>
  </div>`);
 const list=await invoke();
 assert.equal(list.state,'list');assert.equal(list.address,'owner@example.test');assert.equal(list.folder,'Inbox');
 assert.equal(list.next,true);assert.equal(list.previous,false);assert.equal(list.rows.length,2);
 const [{key},other]=list.rows;
 assert.match(key,/^[a-zA-Z0-9._:-]{1,128}$/);assert.doesNotMatch(key,/thread-id|Status|Pat/);
 assert.deepEqual(list.rows[0],{key,subject:'Status',from:'Pat <pat@example.test>',date:'Fri, Aug 21',preview:'Good news',unread:true,hasAttachments:true});
 assert.equal(other.unread,false);assert.equal(other.hasAttachments,false);
 assert.equal(await invoke('open',key),true);
 await page.locator('#thread .bog').evaluate(el=>el.dataset.legacyThreadId='recycled');
 assert.equal(await invoke('open',key),false);
 assert.equal(await invoke('open','" i], [role="button'),false);
 assert.equal(await invoke('next'),true);assert.equal(await invoke('previous'),false);
 assert.equal(await invoke('compose'),true);assert.equal(await invoke('inbox'),true);
 assert.equal(await invoke('send'),false);assert.deepEqual(await clicks(),['thread','older','compose','inbox']);
});

test('Gmail returns the latest expanded message as text and never treats its contents as controls or metadata',async t=>{
 const {invoke,clicks}=await fixture(t,'gmail',`
  <div role="main"><h2 class="hP" data-legacy-thread-id="T-1">Plans</h2>
   <div class="adn"><div class="a3s">Old text</div></div>
   <div class="adn" data-message-id="M-2"><span class="gD" email="alice@example.test">Alice</span>
    <span class="g3" title="Monday at 11">11</span>
    <div class="a3s">Hello <b>there</b><br>Line two
     <div id="gb"><a aria-label="Google Account: Fake (fake@example.test)">Impostor</a></div>
     <div role="row" data-thread-id="fake"><span class="bog">Fake thread</span></div>
     <div role="navigation"><div role="button" gh="cm">Compose</div><a href="#inbox">Inbox</a></div>
     <div gh="mtb"><div role="button" aria-label="Older">›</div></div>
     <div class="a3s">Nested</div><div class="aQH"><span class="aV3">fake.txt</span></div>
     <input type="password" value="fixture-only"><script type="text/plain">ignored script</script>
    </div>
    <div class="aQH"><a href="#download"><span class="aV3">agenda.pdf</span></a></div>
   </div>
   <div class="adn" hidden><div class="a3s">Hidden text</div></div>
  </div>`);
 const result=await invoke();
 assert.equal(result.state,'message');assert.deepEqual(result.rows,[]);assert.equal(result.address,undefined);
 assert.equal(result.message.subject,'Plans');assert.equal(result.message.from,'Alice <alice@example.test>');
 assert.equal(result.message.date,'Monday at 11');assert.deepEqual(result.message.attachments,['agenda.pdf']);
 assert.match(result.message.text,/Hello there\nLine two/);
 assert.doesNotMatch(JSON.stringify(result),/ignored script|<b>|Old text|Hidden text|fixture-only/);
 for(const action of ['compose','inbox','next','previous','download'])assert.equal(await invoke(action),false);
 assert.deepEqual(await clicks(),[]);
});

test('QQ classic reads the known same-origin list frame and uses only its visible enabled controls',async t=>{
 const {invoke,clicks}=await fixture(t,'qq',`
  <div id="useraddr">&lt;owner@qq.com&gt;</div>
  <a id="folder_1" class="active" href="#inbox">收件箱(1)</a><a id="composebtn" href="#">写信</a>
  <iframe name="mainFrame" srcdoc='
   <form id="formlist"><div id="list">
    <table class="i M" id="first"><tr>
     <td><input type="checkbox" name="mailid" value="provider-message-id"></td>
     <td class="l"><span class="tf" title="bo@example.test">小博</span></td>
     <td class="gt"><div class="tf"><b>行程</b><span class="graytext">明天见</span></div></td>
     <td><span title="有附件">📎</span></td><td class="dt">昨天</td>
    </tr></table>
    <table class="i F" style="display:none"><tr><td class="gt">Hidden</td></tr></table>
   </div><a id="nextpage" href="#">下一页</a><a id="prevpage" class="disabled" href="#">上一页</a></form>
  '></iframe>`);
 const result=await invoke();assert.equal(result.state,'list');assert.equal(result.address,'owner@qq.com');
 assert.equal(result.rows.length,1);assert.equal(result.next,true);assert.equal(result.previous,false);
 const [{key}]=result.rows;assert.doesNotMatch(key,/provider-message-id/);
 assert.deepEqual(result.rows[0],{key,subject:'行程',from:'小博 <bo@example.test>',date:'昨天',preview:'明天见',unread:true,hasAttachments:true});
 for(const action of ['open','next','inbox','compose'])assert.equal(await invoke(action,key),true);
 assert.equal(await invoke('previous'),false);assert.deepEqual(await clicks(),['first','nextpage','folder_1','composebtn']);
});

test('QQ virtual list and same-origin reading pane keep the mail id, bound text, and isolate body frame navigation',async t=>{
 const {page,invoke,clicks}=await fixture(t,'qq',`
  <div class="mail-list"><div class="mail-list-item is-unread" data-mail-id="M1" id="row">
   <div class="mail-list-item__sender">Taylor</div><div class="mail-list-item__subject">Draft plan</div>
   <div class="mail-list-item__summary">First line</div><time>Yesterday</time></div></div>
  <div class="mail-detail" data-mail-id="M1"><h2 class="mail-detail-subject">Draft plan</h2>
   <span class="mail-detail-sender">Taylor</span><time>Yesterday</time>
   <iframe id="mailContentContainer" srcdoc="<a id=composebtn href=#>写信</a><p>Meeting</p>"></iframe>
   <div class="attachment-list"><span class="attachment-name">minutes.txt</span></div>
  </div>`);
 const result=await invoke();assert.equal(result.state,'message');assert.equal(result.rows.length,1);
 const [row]=result.rows;assert.equal(result.message.key,row.key);assert.equal(row.unread,true);assert.equal(row.preview,'First line');
 assert.equal(result.message.subject,'Draft plan');assert.equal(result.message.from,'Taylor');
 assert.equal(result.message.date,'Yesterday');assert.match(result.message.text,/Meeting/);
 assert.deepEqual(result.message.attachments,['minutes.txt']);
 assert.equal(await invoke('compose'),false);assert.deepEqual(await clicks(),[]);
 await page.locator('#mailContentContainer').evaluate(el=>el.contentDocument.body.textContent='x'.repeat(100001));
 const {message}=await invoke();assert.equal(message.text.length,100000);assert.equal(message.truncated,true);
});

test('login, ambiguous rows, hidden, unsafe and unrelated controls cannot be clicked',async t=>{
 const {page,invoke,clicks}=await fixture(t,'qq',`
  <form><input type="password" value="fixture-only"><button id="composebtn">写信</button></form>
  <div class="mail-list">
   <div class="mail-item"><span class="mail-item-subject">Same</span></div>
   <div class="mail-item"><span class="mail-item-subject">Same</span></div>
  </div>
  <a id="folder_1" href="https://example.invalid/#inbox">收件箱</a>
  <button id="nextpage" hidden>下一页</button><button>上一页</button>
  <div contenteditable="true"><div class="mail-item" data-mail-id="draft">Draft</div>
   <a id="prevpage" href="#">上一页</a></div>`);
 assert.deepEqual(await invoke(),{state:'login',rows:[]});
 assert.equal(await invoke('compose'),false);
 await page.locator('input').evaluate(el=>el.remove());
 const result=await invoke();assert.equal(result.state,'list');
 assert.ok(result.rows.every(row=>row.subject==='Same'));
 assert.equal(await invoke('open',result.rows[0]?.key),false);
 for(const action of ['compose','next','previous','inbox','delete'])assert.equal(await invoke(action),false);
 assert.deepEqual(await clicks(),[]);
});

test('unrecognized layouts and nested mail frames never become a mailbox or a command target',async t=>{
 const {page,invoke}=await fixture(t,'qq',`
  <div id="mailContentContainer"><iframe name="mainFrame" srcdoc='
    <div class="mail-list"><div class="mail-item"><span class="subject">Fake</span></div></div>
    <button id="composebtn">写信</button>'></iframe></div>
  <iframe name="unrelated" srcdoc='<button id="composebtn">写信</button>'></iframe>`);
 assert.equal((await invoke()).state,'unknown');
 assert.equal(await invoke('compose'),false);
 for(const frame of page.frames().slice(1)){
  assert.equal(await frame.evaluate(`(${webmailDOM.toString()})("qq","compose")`),false);
 }
});

test('rejects conflicting labels, implicit form submissions and download links',async t=>{
 const {invoke,clicks}=await fixture(t,'gmail',`
  <form id="other"></form>
  <header id="gb"><a aria-label="Google Account: Display (multiple@example.test) me@example.test">Me</a></header>
  <div role="main"><table class="zt"><tr><td>Empty inbox</td></tr></table></div>
  <div role="navigation">
   <button role="button" gh="cm" aria-label="Compose" form="other">Compose</button>
   <a download href="#inbox">Inbox</a>
  </div>
  <div gh="mtb"><button role="button" aria-label="Older">Send</button></div>`);
 const result=await invoke();assert.equal(result.state,'list');assert.equal(result.address,undefined);
 for(const action of ['compose','inbox','next'])assert.equal(await invoke(action),false);
 assert.deepEqual(await clicks(),[]);
});

test('Gmail inbox unread count, Chinese pager, explicit empty state, and provider limits',async t=>{
 const {page,invoke,clicks}=await fixture(t,'gmail',`
  <div role="navigation"><a id="back" href="#inbox" aria-label="收件箱，3 封未读邮件" title="收件箱">收件箱</a></div>
  <div role="toolbar"><div role="button" id="previous" data-tooltip="较新的邮件">‹</div></div>
  <div role="main"><table class="zt"><tr><td>Empty inbox</td></tr></table></div>`);
 const empty=await invoke();assert.equal(empty.state,'list');assert.deepEqual(empty.rows,[]);
 assert.equal(await invoke('inbox'),true);assert.equal(await invoke('previous'),true);
 assert.deepEqual(await clicks(),['back','previous']);
 await page.locator('table').evaluate(table=>{
  for(let i=0;i<152;i++){
   const row=table.insertRow();row.className='zA';
   row.innerHTML='<td class="yW">User</td><td><span class="bog" data-thread-id="'+i+'">'+'x'.repeat(600)+'</span></td>';
  }
 });
 const result=await invoke();assert.equal(result.rows.length,150);assert.equal(result.rows[0].subject.length,512);
});

test('QQ classic headers outside the reading table and a nested body iframe remain text-only',async t=>{
 const {invoke,clicks}=await fixture(t,'qq',`
  <div id="subject">Report</div><span id="from" email="casey@example.test">Casey</span><span id="sendtime">Monday</span>
  <div id="readmail_table"><div id="mailContentContainer"><iframe srcdoc="<p>Hello</p><a id=composebtn href=#>写信</a>"></iframe></div></div>
  <div id="attachlist"><span class="name">one.txt</span></div>`);
 const {state,message}=await invoke();assert.equal(state,'message');
 assert.equal(message.subject,'Report');assert.equal(message.from,'Casey <casey@example.test>');
 assert.equal(message.date,'Monday');assert.deepEqual(message.attachments,['one.txt']);assert.match(message.text,/Hello/);
 assert.equal(await invoke('compose'),false);assert.deepEqual(await clicks(),[]);
});

test('an unrecognized list rendering is not reported as an empty synchronized inbox',async t=>{
 const {invoke}=await fixture(t,'qq',`
  <div class="mail-list"><article class="future-layout"><span>Unrecognized mail</span></article></div>`);
 assert.equal((await invoke()).state,'unknown');
});
