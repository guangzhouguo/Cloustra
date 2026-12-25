// Test-only native input, including sandboxed and out-of-process frames.
// The isolated context leaves the website's own script policy and APIs intact.
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {BrowserWindow} from 'electron';
export function registerFixtureEditing(session){session.registerPreloadScript({type:'frame',filePath:fileURLToPath(new URL('./fixture-edit-preload.cjs',import.meta.url))});}
export async function editFrame(wc,frame,text){
 // Cross-site frames can be detached by native editing without an active
 // window. Select the intended frame in the existing protocol driver instead.
 const crossSite=new URL(frame.url).origin!==new URL(wc.getURL()).origin;
 if((crossSite&&!wc.isFocused())||!await nativeEditFrame(wc,frame,text))await protocolEditFrame(wc,frame,text);
}
function nativeEditFrame(wc,frame,text){return new Promise((resolve,reject)=>{
 const requestId=randomUUID(),token=frame.frameToken,ipc=frame.ipc;let phase='sent',inputState;
 const cleanup=()=>{clearTimeout(timer);ipc.removeListener('fixture:editing',progress);ipc.removeListener('fixture:edited',reply);wc.removeListener('destroyed',gone);};
 const fail=error=>{
  cleanup();const state={phase,frameToken:token,detached:frame.detached,inputState};
  try{const window=BrowserWindow.fromWebContents(wc),view=window?.contentView.children.find(v=>v.webContents===wc);Object.assign(state,{windowVisible:window?.isVisible(),windowFocused:window?.isFocused(),viewVisible:view?.getVisible(),viewBounds:view?.getBounds(),contentsFocused:wc.isFocused()});}catch{}
  reject(Error(error.message+': '+JSON.stringify(state)));
 },gone=()=>fail(Error('Native fixture page was destroyed'));
 const progress=(event,id,stage,state)=>{if(id===requestId&&event.senderFrame?.frameToken===token){phase=stage;inputState=state;}};
 // Bind the receipt to the target frame and this edit, rather than depending
 // on WebContents-wide broadcasts and native wrapper object identity.
 const reply=(event,id,ok,error)=>{
  if(id!==requestId)return;
  if(frame.detached||frame.frameToken!==token||event.senderFrame?.frameToken!==token){fail(Error('Native fixture frame changed during edit'));return;}
  cleanup();ok===true?resolve(true):reject(Error('Native fixture edit did not reach the input'+(error?': '+error:'')));
 };
 const timer=setTimeout(()=>{if(phase==='sent'&&!frame.detached&&frame.frameToken===token){cleanup();resolve(false);}else fail(Error('Native fixture edit timed out'));},3000);ipc.on('fixture:editing',progress);ipc.on('fixture:edited',reply);wc.once('destroyed',gone);
 try{frame.send('fixture:edit',requestId,text);}catch(error){fail(error);}
});}
async function protocolEditFrame(wc,frame,text){
 const debug=wc.debugger,owned=!debug.isAttached();if(owned)debug.attach('1.3');let sessionId;
 try{const url=frame.url,token=frame.frameToken,{targetInfos}=await debug.sendCommand('Target.getTargets'),target=targetInfos.find(t=>t.type==='iframe'&&t.url===url);if(target)sessionId=(await debug.sendCommand('Target.attachToTarget',{targetId:target.targetId,flatten:true})).sessionId;
  const tree=(await debug.sendCommand('Page.getFrameTree',{},sessionId)).frameTree;const find=node=>node.frame.url===url?node.frame:(node.childFrames??[]).map(find).find(Boolean),targetFrame=find(tree);if(!targetFrame)throw Error('Native fixture frame changed');const {executionContextId}=await debug.sendCommand('Page.createIsolatedWorld',{frameId:targetFrame.id,worldName:'cloustra-fixture-input',grantUniveralAccess:false},sessionId);
  if(sessionId)await debug.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  // Focus the intended cross-process child from the parent before editing.
  await debug.sendCommand('Runtime.evaluate',{expression:"Array.from(document.querySelectorAll('iframe')).find(f=>f.src==="+JSON.stringify(url)+")?.focus()"});
  const evaluate=async expression=>{const result=await debug.sendCommand('Runtime.evaluate',{expression,contextId:executionContextId,returnByValue:true},sessionId);if(result.exceptionDetails)throw Error(result.exceptionDetails.text);return result.result?.value;};await debug.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true},sessionId);await evaluate("(()=>{const input=document.querySelector('input');input.focus();input.select();return true})()");if(await evaluate('document.querySelector("input").value')!==text){
   await debug.sendCommand('Input.insertText',{text},sessionId);
   // An offscreen cross-process frame may not receive the window's keyboard.
   // Use the same browser editing pipeline in its isolated context in that case.
   if(await evaluate('document.querySelector("input").value')!==text)
    await evaluate("document.execCommand('insertText',false,"+JSON.stringify(text)+")");
  }
  const deadline=Date.now()+2000;do{if(frame.detached||frame.frameToken!==token||frame.url!==url)throw Error('Native fixture frame changed');if(await evaluate('document.querySelector("input").value')===text)return;await new Promise(resolve=>setTimeout(resolve,20));}while(Date.now()<deadline);throw Error('Native fixture edit did not reach the input');
 }finally{if(sessionId)await debug.sendCommand('Target.detachFromTarget',{sessionId}).catch(()=>{});if(owned&&debug.isAttached())debug.detach();}
}
