// This sandboxed preload exposes no page API. Only edit-state booleans leave
// the renderer; values remain in this document's isolated world.
const {ipcRenderer,webFrame}=require('electron');
function install(){
 if(globalThis.__cloustraReadEdits)return;
 const baselines=new WeakMap(),edited=new Set();let opaqueEdit=false;
 const control=event=>event.composedPath().find(e=>e?.nodeType===1&&
  (['INPUT','TEXTAREA','SELECT'].includes(e.tagName)||e.isContentEditable));
 const value=e=>e.isContentEditable?e.innerHTML:e.tagName==='SELECT'?JSON.stringify([...e.options].map(o=>o.selected)):
  ['checkbox','radio'].includes(e.type)?e.checked:e.type==='file'?Array.from(e.files??[],f=>[f.name,f.size,f.lastModified]).toString():e.value;
 const eligible=e=>e&&!(e.tagName==='INPUT'&&['hidden','button','submit','reset'].includes(e.type));
 const remember=event=>{if(!event.isTrusted)return;const e=control(event);if(eligible(e)&&!edited.has(e))baselines.set(e,value(e));};
 // beforeinput captures text before a native edit; pointer/keyboard capture
 // select/checkbox state before their default action. Merely focusing or
 // initializing a control never marks it edited.
 for(const type of ['beforeinput','pointerdown','keydown'])document.addEventListener(type,remember,true);
 const changed=event=>{if(!event.isTrusted)return;const e=control(event);if(eligible(e)){if(!baselines.has(e))baselines.set(e,Symbol('unknown baseline'));if(value(e)===baselines.get(e))edited.delete(e);else edited.add(e);}else if(event.type==='input')opaqueEdit=true;};
 document.addEventListener('input',changed,true);document.addEventListener('change',changed,true);
 document.addEventListener('reset',event=>{queueMicrotask(()=>{if(event.defaultPrevented)return;for(const e of edited)if(e.form===event.target){edited.delete(e);baselines.delete(e);}});},true);
 Object.defineProperty(globalThis,'__cloustraReadEdits',{value:()=>{
  for(const e of edited){if(!e.isConnected){edited.delete(e);continue;}if(value(e)!==baselines.get(e))return true;edited.delete(e);}
  return opaqueEdit;
 }});
}
const world=4322,script='('+install.toString()+')()',query='typeof __cloustraReadEdits === "function" ? __cloustraReadEdits() : null';
const initialize=frame=>frame.executeJavaScriptInIsolatedWorld(world,[{code:script}]).catch(()=>{});
void initialize(webFrame);
// Electron omits preload in initial about:blank children. Install the same
// unprivileged observer in local child worlds when those frames are created.
const children=frame=>{for(let child=frame.firstChild;child;child=child.nextSibling){void initialize(child);children(child);}};
new MutationObserver(records=>{if(records.some(r=>Array.from(r.addedNodes).some(n=>n.nodeType===1&&(n.localName==='iframe'||n.querySelector?.('iframe')))))children(webFrame);}).observe(document,{childList:true,subtree:true});
document.addEventListener('DOMContentLoaded',()=>children(webFrame),{once:true});
document.addEventListener('load',event=>{if(event.target?.localName==='iframe')children(webFrame);},true);
ipcRenderer.on('cloustra:inspect-edits',async(_event,requestId,tokens)=>{
 if(typeof requestId!=='string'||!Array.isArray(tokens)||tokens.length>1024)return;
 const results=await Promise.all(tokens.map(async token=>{try{const frame=webFrame.findFrameByToken(token);return {token,dirty:frame?await frame.executeJavaScriptInIsolatedWorld(world,[{code:query}]):null};}catch{return {token,dirty:null};}}));
 ipcRenderer.send('cloustra:edit-state',requestId,results);
});
