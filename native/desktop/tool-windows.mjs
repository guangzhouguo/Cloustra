const toolIdPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export function toolWindowId(sourceUrl,{url,frameName,postBody}){
 if(!sourceUrl)return null;
 const source=new URL(sourceUrl),target=new URL(url);
 if(postBody||!['http:','https:'].includes(source.protocol)||target.origin!==source.origin||target.pathname!==source.pathname||target.username||target.password||target.hash)return null;
 const entries=[...target.searchParams];
 if(entries.length!==1||entries[0][0]!=='butlerToolWindow')return null;
 const id=entries[0][1];
 return toolIdPattern.test(id)&&frameName===`butler-tool-${id}`?id:null;
}

export function guardToolWindow(window,opener,id,url,openWebsite){
 const contents=window.webContents;
 const stayOnCarrier=(event,destination)=>{
  if(destination!==url)event.preventDefault();
 };
 contents.on('will-navigate',stayOnCarrier);
 contents.on('will-redirect',stayOnCarrier);
 contents.setWindowOpenHandler(details=>{
  const target=new URL(details.url);
  if(!details.postBody&&['http:','https:'].includes(target.protocol)&&target.origin!==new URL(url).origin&&!target.username&&!target.password)queueMicrotask(()=>openWebsite(target.href));
  return {action:'deny'};
 });
 let returning=false,canClose=false;
 window.on('close',event=>{
  if(canClose||opener.isDestroyed())return;
  event.preventDefault();
  if(returning)return;
  returning=true;
  const script=`(()=>{
   const detail={id:${JSON.stringify(id)}};
   window.dispatchEvent(new CustomEvent('butler-native-tool-window-return',{detail}));
   return detail.safeToClose===true;
  })()`;
  // The editor must be back in the source document before Chromium tears down
  // the carrier. Closing from its own toolbar uses the same handshake.
  void opener.executeJavaScript(script).catch(()=>false).then(restored=>{
   returning=false;
   if(window.isDestroyed()||(!restored&&!opener.isDestroyed()))return;
   canClose=true;
   window.close();
  });
 });
}
