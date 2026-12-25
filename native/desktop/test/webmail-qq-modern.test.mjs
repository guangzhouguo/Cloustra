import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {chromium} from 'playwright-core';
import {webmailDOM} from '../webmail-dom.mjs';

let browser;
before(async()=>{browser=await chromium.launch({headless:true,channel:process.platform==='win32'?'msedge':'chrome'});});
after(async()=>{await browser?.close();});

async function fixture(t,html){
 const page=await browser.newPage({offline:true});
 t.after(()=>page.close());
 await page.setContent(html);
 await page.evaluate(()=>{
  window.clicks=[];
  document.addEventListener('click',event=>{
   event.preventDefault();
   clicks.push(event.target.closest('[id]')?.id);
  },true);
 });
 const invoke=(...args)=>page.evaluate(`(${webmailDOM.toString()})(...${JSON.stringify(['qq',...args])})`);
 return {page,invoke,clicks:()=>page.evaluate(()=>clicks)};
}

const messages=[
 {from:'展览小组',subject:'展览安排',preview:'周三布展',date:'10:42',hasAttachments:false},
 {from:'图书馆',subject:'新书清单',preview:'本月新增书目',date:'09:05',hasAttachments:true},
 {from:'活动中心',subject:'报名确认',preview:'请保留回执',date:'昨天 16:50',hasAttachments:false},
];
function item(index,named=false){
 const {from,subject,preview,date,hasAttachments}=messages[index];
 const field=name=>named?' class="mail-list-item-'+name+'"':'';
 return `<div id="row-${index}"${named?' class="mail-list-item"':''}>
  <input id="check-${index}" type="checkbox">
  <span${field('sender')}>${from}</span>
  <div><span${field('subject')}>${subject}</span><span${field('summary')}> - ${preview}</span></div>
  ${hasAttachments?'<span id="attachment" title="附件">📎</span>':''}
  <span${field('time')}>${date}</span>
 </div>`;
}
function inbox(named=false){
 return `<header>QQ邮箱 <span>fixture@qq.com</span></header>
  <aside><button id="compose">写信</button><button id="inbox">收件箱 311</button></aside>
  <main>
   <h1>收件箱</h1><span>共 1,220 封</span>
   <div><input type="checkbox" id="all"><button id="delete">删除</button></div>
   <section${named?' class="mail-list"':''}>
    <h2>今天</h2>${item(0,named)}${item(1,named)}
    <h2>昨天</h2>${item(2,named)}
   </section>
  </main>`;
}

for(const named of [false,true]){
 test('QQ modern inbox reads grouped rows and opens only the selected mail '+(named?'with mail-list-item classes':'without class names'),async t=>{
  const {invoke,clicks}=await fixture(t,inbox(named));
  const result=await invoke();
  assert.equal(result.state,'list');
  assert.deepEqual(result.rows.map(({from,subject,preview,date,hasAttachments})=>({from,subject,preview,date,hasAttachments})),messages);
  assert.equal(result.address,'fixture@qq.com');
  assert.equal(result.folder,'收件箱');
  assert.equal(new Set(result.rows.map(row=>row.key)).size,3);
  const {key}=result.rows[1];
  assert.match(key,/^qq-[a-z0-9-]+$/);
  assert.deepEqual(await clicks(),[]);
  assert.equal(await invoke('open',key),true);
  for(const action of ['delete','send','download'])assert.equal(await invoke(action),false);
  assert.deepEqual(await clicks(),['row-1']);
 });
}

test('QQ structural detection rejects stale and ambiguous rows, hidden copies and login pages',async t=>{
 const {page,invoke,clicks}=await fixture(t,inbox());
 const result=await invoke();
 assert.equal(result.state,'list');
 const {key}=result.rows[1];
 await page.locator('#row-1').evaluate(row=>{
  const copy=row.cloneNode(true);
  copy.hidden=true;
  row.after(copy);
  row.querySelector('div span').textContent='已被另一封邮件替换';
 });
 assert.equal(await invoke('open',key),false);
 await page.locator('#row-0').evaluate(row=>row.after(row.cloneNode(true)));
 assert.equal(await invoke('open',result.rows[0].key),false);
 assert.equal(await invoke('open','" i], button'),false);
 await page.evaluate(()=>document.body.insertAdjacentHTML('afterbegin','<input type="password">'));
 assert.deepEqual(await invoke(),{state:'login',rows:[]});
 assert.equal(await invoke('open',key),false);
 assert.deepEqual(await clicks(),[]);
});

test('QQ structural detection ignores mailbox lookalikes in untrusted, hidden or editable content',async t=>{
 const {invoke,clicks}=await fixture(t,`
  <div id="mailContentContainer">${inbox()}</div>
  <div role="dialog">${inbox()}</div>
  <div contenteditable="true">${inbox()}</div>
  <div hidden>${inbox()}</div>`);
 const result=await invoke();
 assert.equal(result.state,'unknown');
 assert.deepEqual(result.rows,[]);
 assert.equal(result.address,undefined);
 for(const action of ['open','compose','inbox','next','previous'])assert.equal(await invoke(action),false);
 assert.deepEqual(await clicks(),[]);
});

test('QQ structural rows cannot trigger links or form submissions',async t=>{
 const {page,invoke,clicks}=await fixture(t,inbox());
 const result=await invoke();
 assert.equal(result.state,'list');
 await page.locator('#row-1').evaluate(row=>{
  const link=document.createElement('a');
  link.href='https://example.invalid/';
  row.replaceWith(link);
  link.append(row);
 });
 await page.locator('#row-2').evaluate(row=>{
  const form=document.createElement('form'),button=document.createElement('button');
  row.replaceWith(form);
  form.append(button);
  button.append(row);
 });
 for(const row of result.rows.slice(1))assert.equal(await invoke('open',row.key),false);
 assert.deepEqual(await clicks(),[]);
});
