// Both pages run as same-origin scripts with no dependency on the React bundle.
export const standaloneLanguage=String.raw`
// Run once on the static shell before any user or device data is inserted.
function localizeShell(labels){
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
}
`;
