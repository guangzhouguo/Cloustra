'use strict';
// Disposable generic projection client: no DOCX parser, Word WASM or external libraries.
const CHANNEL='butler-word-projection-v1';
let session='',storageScope='',pollTimer,readyTimer;
const bridgeRequests=new Map();
function rpc(operation,extra={}) {
  return new Promise((resolve,reject)=>{if(!session){reject(Error('请从已配对的云舱入口打开实验。'));return;}
    const id=crypto.randomUUID(),timer=setTimeout(()=>{bridgeRequests.delete(id);reject(Error('主机响应尚未确认，请恢复连接后重试。'));},30000);
    bridgeRequests.set(id,{resolve,reject,timer});window.parent.postMessage({channel:CHANNEL,type:'request',session,id,operation,...extra},location.origin);
  });
}
async function bridgeFetch(url,init) {
  const value=init?.method==='POST'?await rpc('apply',{body:JSON.parse(init.body)}):await rpc('snapshot',{since:new URL(url,location.href).searchParams.get('since')||undefined});
  return {status:value.status,ok:value.status>=200&&value.status<300,json:async()=>value.body};
}
const paper = document.getElementById('paper');
const status = document.getElementById('status');
const light = document.getElementById('light');
const conflicts = document.getElementById('conflicts');
const nodes = new Map();
const drafts = new Map();
let projection, pending = null, sending = false, composing = false, timer, pollBusy = false, mutationEpoch = 0, failure = '', storageFailure = false;
const hash = async text => [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))].map(b=>b.toString(16).padStart(2,'0')).join('');
function difference(before, after) {
  const a=Array.from(before),b=Array.from(after);let start=0,end=0;
  while(start<a.length&&start<b.length&&a[start]===b[start])start++;
  while(end<a.length-start&&end<b.length-start&&a[a.length-1-end]===b[b.length-1-end])end++;
  return {start,deleteCount:a.length-start-end,insertText:b.slice(start,b.length-end).join('')};
}
function persist() {
  if(!projection)return;
  try{localStorage.setItem(storageScope+projection.fileId,JSON.stringify({drafts:[...drafts],pending}));storageFailure=false;}
  catch{storageFailure=true;}
}
function restore() {
  try{const value=JSON.parse(localStorage.getItem(storageScope+projection.fileId)||'null');
    if(value&&Array.isArray(value.drafts))for(const [id,draft]of value.drafts)if(typeof id==='string'&&typeof draft.text==='string'&&typeof draft.base==='string')drafts.set(id,draft);
    if(value?.pending?.request?.requestId&&Array.isArray(value.pending.sent))pending=value.pending;
  }catch{failure='本地记录无法读取，请保留当前页面后核对。';}
}
function displayStatus() {
  if(pending?.blocked)failure='上次写回需要核对，请点击下方按钮读取主机当前内容';
  const conflicting=[...drafts.values()].filter(v=>v.conflict).length;
  let state='saved',text='已写入主机测试源文件';
  if(sending||pending){state='pending';text='后台同步中 · 可以继续输入';}
  else if(drafts.size){state='pending';text='修改已记在本机 · 等待同步';}
  if(failure){state='error';text=failure+'；本地修改保留';}
  if(conflicting){state='error';text=conflicting+' 处两端修改待核对 · 已保留本地文字';}
  if(storageFailure){state='error';text='本机记录空间不可用，请保留页面并恢复同步';}
  status.textContent=text;light.className='light '+state;
  document.documentElement.dataset.syncState=state;
  for(const [id,node]of nodes){node.classList.toggle('local',drafts.has(id));node.classList.toggle('conflict',!!drafts.get(id)?.conflict);}
  conflicts.replaceChildren();
  if(pending?.blocked){const card=document.createElement('div');card.className='conflict-card';const button=document.createElement('button');button.textContent='核对主机当前内容';button.onclick=async()=>{button.disabled=true;try{const response=await bridgeFetch('/api/projection');const value=await response.json();if(!response.ok)throw Error(value.error||'无法核对主机文件');for(const item of pending.sent){const draft=drafts.get(item.id);if(draft)draft.conflict=true;}pending=null;failure='';renderProjection(value);}catch(error){failure=error.message;displayStatus();}};card.append(button);conflicts.append(card);}
  for(const [id,draft]of drafts){if(!draft.conflict)continue;
    const card=document.createElement('div');card.className='conflict-card';
    const heading=document.createElement('strong');heading.textContent='这一段在主机上也发生了变化';card.append(heading);
    const remote=projection.blocks.find(v=>v.id===id);
    const content=document.createElement('p');content.textContent='主机：'+(remote?.text??'段落已删除')+'\n本地：'+draft.text;card.append(content);
    const useMac=document.createElement('button');useMac.textContent='采用主机内容';useMac.onclick=()=>{drafts.delete(id);persist();renderProjection(projection);};card.append(useMac);
    if(remote?.editable){const useLocal=document.createElement('button');useLocal.textContent='用本地内容更新此段';useLocal.onclick=()=>{draft.base=remote.text;draft.conflict=false;persist();displayStatus();schedule(0);};card.append(useLocal);}
    conflicts.append(card);
  }
}
function blockNode(block) {
  const node=document.createElement('div');node.className='paragraph'+(block.heading?' heading':'');node.dataset.blockId=block.id;
  node.setAttribute('role','textbox');node.setAttribute('aria-label',block.editable?'可编辑段落':'只读段落');node.setAttribute('aria-multiline','true');
  node.contentEditable=block.editable?'plaintext-only':'false';
  if(['left','right','center','justify'].includes(block.align))node.style.textAlign=block.align;
  node.addEventListener('compositionstart',()=>{composing=true;clearTimeout(timer);});
  node.addEventListener('compositionend',()=>{composing=false;recordInput(node);schedule();});
  node.addEventListener('input',()=>recordInput(node));
  node.addEventListener('blur',()=>{if(!drafts.has(block.id)){const latest=projection.blocks.find(v=>v.id===block.id);if(latest)updateNode(node,latest);}});
  nodes.set(block.id,node);updateNode(node,block);return node;
}
function updateNode(node,block) {
  const draft=drafts.get(block.id),text=draft?.text??block.text;
  if(document.activeElement===node)return;
  if(node.textContent===text)return;
  if(draft){node.textContent=text;return;}
  node.replaceChildren();
  if(block.spans?.map(v=>v.text).join('')===text&&block.spans.length){for(const run of block.spans){const span=document.createElement('span');span.textContent=run.text;if(run.bold)span.style.fontWeight='700';if(run.italic)span.style.fontStyle='italic';if(run.color)span.style.color=run.color;node.append(span);}}
  else node.textContent=text;
}
function layoutKey(value){return JSON.stringify(value.layout);}
function renderProjection(next,acknowledged=false) {
  const previous=projection;projection=next;
  document.getElementById('name').textContent=next.name;
  document.getElementById('revision').textContent='主机版本 '+next.revision.slice(0,10);
  document.getElementById('delay').textContent=next.responseDelayMs?'实验响应延迟 '+next.responseDelayMs+' ms':'';
  for(const [id,draft]of drafts){const remote=next.blocks.find(v=>v.id===id);if(!acknowledged&&(!remote||remote.text!==draft.base))draft.conflict=true;}
  const map=new Map(next.blocks.map(v=>[v.id,v]));
  if(!nodes.size||layoutKey(previous||{layout:[]})!==layoutKey(next)){
    // Defer structural remounts while a native input is active; drafts remain durable.
    if(!nodes.size||!paper.contains(document.activeElement)){
      nodes.clear();paper.replaceChildren();
      const make=id=>map.has(id)?blockNode(map.get(id)):document.createTextNode('');
      for(const item of next.layout){if(item.type==='paragraph')paper.append(make(item.id));else if(item.type==='table'){const table=document.createElement('table');for(const row of item.rows){const tr=document.createElement('tr');for(const cell of row){const td=document.createElement('td');for(const id of cell)td.append(make(id));tr.append(td);}table.append(tr);}paper.append(table);}}
    }
  }
  for(const block of next.blocks){const node=nodes.get(block.id);if(node)updateNode(node,block);}
  persist();displayStatus();
}
function recordInput(node) {
  const id=node.dataset.blockId,base=projection.blocks.find(v=>v.id===id);if(!base)return;
  const prior=drafts.get(id);
  drafts.set(id,{base:prior?.base??base.text,text:node.innerText.replace(/\r\n?/g,'\n'),conflict:prior?.conflict||false});
  failure='';persist();displayStatus();if(!composing)schedule();
}
function schedule(delay=350){clearTimeout(timer);timer=setTimeout(flush,delay);}
async function flush() {
  if(!projection||sending||composing||pending?.blocked)return;
  sending=true;mutationEpoch++;displayStatus();
  try{
    if(!pending){
      for(const [id,draft]of drafts)if(draft.base===draft.text&&!draft.conflict)drafts.delete(id);
      const sent=[...drafts].filter(([,draft])=>!draft.conflict).slice(0,100).map(([id,draft])=>({id,base:draft.base,text:draft.text}));
      if(!sent.length)return;
      const operations=await Promise.all(sent.map(async item=>({targetId:item.id,beforeHash:await hash(item.base),...difference(item.base,item.text)})));
      pending={request:{requestId:crypto.randomUUID(),operations},sent};persist();
    }
    const current=pending;
    const response=await bridgeFetch('/api/operations',{method:'POST',headers:{'Content-Type':'application/json','X-Word-Projection':'1'},body:JSON.stringify(current.request)});
    const value=await response.json();
    if(!response.ok){
      if(response.status===422){pending.blocked=true;failure=value.error||'本批修改需要核对';persist();}
      else if(response.status===409&&value.projection){pending=null;renderProjection({...value.projection,responseDelayMs:projection.responseDelayMs});failure='';schedule();}
      else{failure=value.error||'写回尚未确认';schedule(2500);}
      return;
    }
    for(const sent of current.sent){const draft=drafts.get(sent.id),remote=value.blocks.find(v=>v.id===sent.id);
      if(!draft)continue;
      if(draft.text===sent.text)drafts.delete(sent.id);
      else if(remote){draft.base=remote.text;draft.conflict=false;}
    }
    pending=null;failure='';renderProjection({...value,responseDelayMs:projection.responseDelayMs},true);
    if(drafts.size)schedule();
  }catch{failure='连接中断，等待重试';persist();schedule(2000);}
  finally{sending=false;persist();displayStatus();}
}
async function poll() {
  if(pollBusy||sending||pending||composing)return;
  pollBusy=true;const epoch=mutationEpoch;
  try{const response=await bridgeFetch('/api/projection'+(projection?'?since='+projection.revision:''));
    if(response.status===204)return;
    const value=await response.json();if(epoch!==mutationEpoch||sending||pending)return;if(!response.ok)throw Error(value.error||'无法读取主机文件');
    if(!projection){projection=value;restore();}
    renderProjection(value);if(drafts.size||pending)schedule();
  }catch(error){if(epoch===mutationEpoch){failure=error.message||'暂时无法读取主机文件';displayStatus();}}
  finally{pollBusy=false;}
}
document.getElementById('retry').onclick=()=>{failure='';pending||drafts.size?flush():poll();};
window.addEventListener('online',()=>{failure='';schedule(0);});
document.getElementById('download').onclick=async event=>{event.preventDefault();try{const value=await rpc('download');if(value.status>=400)throw Error(value.body?.error||'下载失败');}catch(error){failure=error.message;displayStatus();}};
window.addEventListener('message',event=>{
  const v=event.data;if(event.source!==window.parent||event.origin!==location.origin||v?.channel!==CHANNEL)return;
  if(v.type==='init'&&!session&&typeof v.session==='string'&&typeof v.storageScope==='string'){
    clearInterval(readyTimer);session=v.session;storageScope=v.storageScope;poll();pollTimer=setInterval(poll,1000);
  }else if(v.type==='response'&&v.session===session){const request=bridgeRequests.get(v.id);if(request){clearTimeout(request.timer);bridgeRequests.delete(v.id);request.resolve(v);}}
});
if(window.parent!==window){const ready=()=>window.parent.postMessage({channel:CHANNEL,type:'ready'},location.origin);ready();readyTimer=setInterval(ready,500);}
if(window.parent===window){failure='请从已配对的云舱 Word 实验入口打开';displayStatus();}
