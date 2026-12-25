// Public share pages use the same saved choice as the workspace on this origin.
(() => {
  const key = 'mac-butler.theme';
  const sceneryKey = 'mac-butler.town-scenery';
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  function update() {
    let theme, scenery;
    try {
      theme = localStorage.getItem(key);
      scenery = localStorage.getItem(sceneryKey);
    } catch { /* The system appearance still works. */ }
    const root=document.documentElement;
    root.dataset.interfaceTheme='classic';
    root.dataset.townScenery=scenery==='forest'||scenery==='square'?scenery:'river';
    root.dataset.theme=theme==='light'||theme==='dark'?theme:system.matches?'dark':'light';
  }
  update();
  if (system.addEventListener) system.addEventListener('change', update);
  else system.addListener(update);
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === sceneryKey || event.key === null) update();
  });
})();

// Apply only to the static shell, before any shared content is inserted.
window.localizeShareShell=function(labels){
 let language;
 try{language=localStorage.getItem('cloustra:language');}catch{}
 const english=language==='en';
 if(english){
  document.documentElement.lang='en';
  const text=(raw)=>Object.hasOwn(labels,raw.trim())?raw.replace(raw.trim(),()=>labels[raw.trim()]):raw;
  document.title=text(document.title);
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  for(let node=walker.nextNode();node;node=walker.nextNode())if(node.nodeValue)node.nodeValue=text(node.nodeValue);
  for(const el of document.querySelectorAll('[title],[aria-label],[placeholder],[alt]')){
   for(const key of ['title','aria-label','placeholder','alt']){
    const raw=el.getAttribute(key);
    if(raw)el.setAttribute(key,text(raw));
   }
  }
 }
 return (zh,en)=>english?en:zh;
};
