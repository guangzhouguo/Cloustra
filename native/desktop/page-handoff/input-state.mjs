import {randomUUID} from 'node:crypto';

// Inspect every current frame without evaluating page-world JavaScript or
// scanning form values. Never accept a response from another frame/document.
export async function hasUnsavedInput(wc){
 const frames=wc.mainFrame.framesInSubtree.map(frame=>({frame,url:frame.url,token:frame.frameToken,processId:frame.processId}));
 const groups=new Map();
 for(const entry of frames){
  let owner=entry.frame;
  while(owner.parent&&(!owner.url||owner.url==='about:blank')&&owner.parent.processId===entry.processId)owner=owner.parent;
  if(!groups.has(owner))groups.set(owner,[]);groups.get(owner).push(entry);
 }
 const id=randomUUID(),states=new Map();
 await new Promise((resolve,reject)=>{
  let timer;
  const cleanup=()=>{clearTimeout(timer);wc.removeListener('ipc-message',message);wc.removeListener('destroyed',gone);};
  const fail=error=>{cleanup();reject(error);};
  const gone=()=>fail(Error('网页已关闭'));
  const message=(event,channel,requestId,results)=>{
   if(channel!=='cloustra:edit-state'||requestId!==id)return;
   const entries=groups.get(event.senderFrame);if(!entries||!Array.isArray(results))return;
   for(const entry of entries){const result=results.find(r=>r?.token===entry.token);if(typeof result?.dirty!=='boolean'){fail(Error('网页编辑状态尚未就绪'));return;}states.set(entry.frame,result.dirty);}
   if(states.size===frames.length){cleanup();resolve();}
  };
  wc.on('ipc-message',message);wc.once('destroyed',gone);
  timer=setTimeout(()=>fail(Error('网页编辑状态检查超时')),1500);timer.unref?.();
  try{for(const[owner,entries]of groups)owner.send('cloustra:inspect-edits',id,entries.map(e=>e.token));}catch(error){fail(error);}
 });
 if(wc.isDestroyed()||frames.some(e=>e.frame.detached||e.frame.url!==e.url||e.frame.frameToken!==e.token)||wc.mainFrame.framesInSubtree.length!==frames.length)throw Error('嵌入网页已变化，请在原设备确认');
 return [...states.values()].some(Boolean);
}
