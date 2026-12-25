/** Keep the extension page in its own window; hand web links to ordinary website tabs. */
export function bindExtensionPopup(contents,extensionURL,openWebTab){
 const extension=new URL(extensionURL);
 function ownsPage(url){
  return url?.protocol==='chrome-extension:'&&url.host===extension.host;
 }
 function openWebsite(url){
  if(!url||!['http:','https:'].includes(url.protocol)||url.username||url.password)return;
  if(ownsPage(URL.parse(contents.getURL())))openWebTab(url.href);
 }
 contents.setWindowOpenHandler(({url,postBody})=>{
  if(!postBody)openWebsite(URL.parse(url));
  return {action:'deny'};
 });
 contents.on('will-navigate',event=>{
  const url=URL.parse(event.url);
  if(ownsPage(url))return;
  event.preventDefault();
  openWebsite(url);
 });
}
