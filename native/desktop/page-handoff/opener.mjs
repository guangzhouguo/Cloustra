// Export only the relationship, never the opener's URL or page contents.
const RELATION = 'Boolean(window.opener && !window.opener.closed)';
export async function hasLiveOpener(contents) {
 const linked=await contents.executeJavaScriptInIsolatedWorld(4323,[{code:RELATION}]);
 if(typeof linked!=='boolean')throw Error('无法确认网页关联，请在原设备操作');
 return linked;
}
export function observeOpener(tab,parent,changed) {
 const contents=tab.view.webContents;let generation=0;
 const refresh=()=>{
  const current=++generation;
  void hasLiveOpener(contents).then(linked=>{
   if(current!==generation||contents.isDestroyed())return;
   if(tab.popupLinked!==linked){tab.popupLinked=linked;changed();}
  },()=>{});
 };
 contents.on('dom-ready',refresh);contents.on('did-stop-loading',refresh);
 parent.once('destroyed',refresh);
 contents.once('destroyed',()=>{generation++;parent.removeListener('destroyed',refresh);});
}
