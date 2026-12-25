const previewBase=/^\/_developer-preview\/r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;

export function personalMessagesUrl():string|null {
 const base=document.querySelector('meta[name="butler-client-base"]')?.getAttribute('content')??'';
 if(!previewBase.test(base))return null;
 const entries=['/','/index.html','/_developer-preview/','/_developer-preview/index.html',base+'/',base+'/index.html'];
 return entries.includes(location.pathname)?location.pathname+'?townPage=messages':null;
}

export function isSocialPage():boolean {
 if(/^\/social(?:\/|\/meet\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/?)?$/i.test(location.pathname))return true;
 return location.search==='?townPage=messages'&&personalMessagesUrl()!==null;
}
