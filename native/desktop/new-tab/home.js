window.setShellLanguage?.(document.documentElement.lang);
const shellText=window.shellText??(s=>s);
document.title=shellText(document.title);
const defaults=[{name:'ChatGPT',url:'https://chatgpt.com/',icon:'chatgpt',label:'◎'},{name:'Gmail',url:'https://mail.google.com/',icon:'gmail',label:'M'},{name:'YouTube',url:'https://www.youtube.com/',icon:'youtube',label:''}];
const key='cloustra.shortcuts.v1',$=id=>document.getElementById(id);
function website(value){try{let url=new URL(value.includes('://')?value:'https://'+value);return ['https:','http:'].includes(url.protocol)&&url.hostname&&!url.username&&!url.password?url.href:null;}catch{return null;}}
let shortcuts=defaults;
try{const raw=localStorage.getItem(key);if(raw&&raw.length<32768){const saved=JSON.parse(raw);if(Array.isArray(saved)&&saved.length<=10&&saved.every(s=>s&&typeof s.name==='string'&&s.name.trim()&&s.name.length<=40&&typeof s.url==='string'&&s.url.length<=2048&&website(s.url)))shortcuts=saved;}}catch{}
function save(){try{localStorage.setItem(key,JSON.stringify(shortcuts));$('notice').textContent='';}catch{$('notice').textContent=shellText('本次修改已应用，但暂时无法保存快捷方式。');}}
function render(){
 const root=$('shortcuts');root.replaceChildren();
 shortcuts.forEach((entry,index)=>{const tile=document.createElement('div');tile.className='shortcut';const link=document.createElement('a');link.href=website(entry.url);link.title=entry.url;const icon=document.createElement('span');icon.className='tile-icon '+(['chatgpt','gmail','youtube'].includes(entry.icon)?entry.icon:'');icon.setAttribute('aria-hidden','true');icon.textContent=entry.label??entry.name[0].toUpperCase();const label=document.createElement('span');label.className='tile-label';label.textContent=entry.name;link.append(icon,label);const remove=document.createElement('button');remove.type='button';remove.className='remove';remove.textContent='×';remove.setAttribute('aria-label',shellText('移除快捷方式 ')+entry.name);remove.addEventListener('click',()=>{shortcuts.splice(index,1);save();render();});tile.append(link,remove);root.append(tile);});
 if(shortcuts.length<10){const add=document.createElement('button');add.type='button';add.className='shortcut add';const icon=document.createElement('span');icon.className='tile-icon';icon.textContent='＋';icon.setAttribute('aria-hidden','true');const label=document.createElement('span');label.className='tile-label';label.textContent=shellText('添加快捷方式');add.append(icon,label);add.addEventListener('click',()=>{$('shortcut-form').reset();$('shortcut-error').textContent='';$('shortcut-dialog').showModal();});root.append(add);}
}
$('search').addEventListener('submit',event=>{event.preventDefault();const value=$('query').value.trim();if(!value)return;const looksLikeURL=/^https?:\/\//i.test(value)||/^[\w.-]+\.[a-z]{2,}(?:[/:]|$)/i.test(value)&&!/[\s]/.test(value);location.assign(looksLikeURL&&website(value)||'https://www.google.com/search?q='+encodeURIComponent(value));});
$('cancel').addEventListener('click',()=>$('shortcut-dialog').close());
$('shortcut-form').addEventListener('submit',event=>{event.preventDefault();const name=$('shortcut-name').value.trim(),url=website($('shortcut-url').value.trim());if(!name||!url){$('shortcut-error').textContent=shellText('请输入名称及有效的 HTTP 或 HTTPS 网址。');return;}if(shortcuts.length>=10)return;shortcuts.push({name,url});save();render();$('shortcut-dialog').close();});
render();
