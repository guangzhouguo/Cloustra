const viewText=(window.localizeShareShell??(()=>zh=>zh))({
  "共享网页空间": "Shared web space",
  "正在读取空间…": "Loading space…",
  "刷新空间": "Refresh space",
  "共享页面导航": "Shared pages",
  "文件由来源电脑提供。页面或文件下载完成前，来源主机需要保持在线。": "Keep the source computer online until all pages and files finish downloading.",
  "完整接收此空间": "Download this space",
  "在云舱桌面版的“网页空间”中可保存独立的离线副本。": "Save an independent offline copy in Web Spaces on Cloustra desktop."
});
const params=new URLSearchParams(location.search),id=params.get('share'),key=new URLSearchParams(location.hash.slice(1)).get('key'),uuid=/^[a-f0-9-]{36}$/i;
const $=id=>document.getElementById(id);let state,current=params.get('page'),generation=0;
async function read(path,html=false){const response=await fetch(new URL('api/'+id+path,location.href),{headers:{'X-Cloustra-Space-Token':key},credentials:'omit',cache:'no-store',redirect:'error'});if(!response.ok){let detail;try{detail=(await response.json()).error;}catch{}throw Error(detail||viewText('空间暂不可读（',"Space unavailable (")+response.status+'）');}return html?response.text():response.json();}
async function page(pageId){const ticket=++generation;try{const html=await read('/pages/'+pageId,true);if(ticket!==generation)return;const doc=new DOMParser().parseFromString(html,'text/html'),view=doc.querySelector('main.space-page'),style=doc.querySelector('style');if(!view||!style||doc.querySelector('script'))throw Error(viewText('页面格式无效',"Invalid page format"));const content=$('content');
 // Earlier hosts put the author's canvas on the document body only.
 content.style.backgroundColor=doc.body.style.backgroundColor;
 content.replaceChildren(style.cloneNode(true),view.cloneNode(true));
 for(const button of $('navigation').querySelectorAll('button')){
  if(button.dataset.page===pageId)button.setAttribute('aria-current','page');
  else button.removeAttribute('aria-current');
 }
 current=pageId;$('content').onclick=follow;$('error').textContent='';}catch(e){if(ticket===generation)$('error').textContent=e.message;}}
function follow(event){const link=event.target.closest('a[data-page]');if(link){event.preventDefault();if(state.space.pages.some(p=>p.id===link.dataset.page))void page(link.dataset.page);}}
async function load(){try{if(!id||!uuid.test(id)||!key||!/^[a-f0-9]{64}$/.test(key))throw Error(viewText('请使用完整的空间邀请链接',"Open the full invitation link"));$('status').textContent=viewText('正在读取授权页面与文件状态…',"Checking access and file status…");state=await read('');$('space-title').textContent=state.space.title;$('navigation').replaceChildren(...state.space.pages.map(p=>{const b=document.createElement('button');b.type='button';b.dataset.page=p.id;b.textContent=p.title;b.onclick=()=>void page(p.id);return b;}));$('status').textContent=state.space.files.length+viewText(' 个文件 · '," files · ")+(state.download?viewText('允许下载原文件',"Original downloads allowed"):viewText('仅浏览与预览',"View and preview only"));const target=state.space.pages.some(p=>p.id===current)?current:state.space.homePageId;await page(target);}catch(e){$('space-title').textContent=viewText('共享网页空间',"Shared web space");$('error').textContent=e.message;$('status').textContent='';}}
$('refresh').onclick=()=>void load();$('receive').onclick=()=>{$('receive-note').textContent=viewText('请在云舱桌面版进入“网页空间 → 接收空间”，粘贴当前分享链接。接收完成后可离线打开。',"On Cloustra desktop, open Web Spaces → Receive space and paste this link. You can open the space offline once downloaded.");};void load();
