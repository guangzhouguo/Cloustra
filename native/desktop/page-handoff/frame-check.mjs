// A short-lived protocol session inspects only this page's frame tree. It does
// not change the network observer or the background browser's protocol owner.
export async function readIsolatedFrames(wc,expression){
 const debug=wc.debugger,owned=!debug.isAttached();if(owned)debug.attach('1.3');
 let root,closed=false;const sessions=new Map(),pending=new Set();
 const send=(sessionId,method,params={})=>debug.sendCommand(method,params,sessionId);
 const prepare=sessionId=>{const work=send(sessionId,'Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true,filter:[{type:'iframe',exclude:false},{exclude:true}]});pending.add(work);void work.finally(()=>pending.delete(work)).catch(()=>{});return work;};
 const message=(_event,method,params,parent)=>{
  if(closed||!sessions.has(parent))return;
  if(method==='Target.attachedToTarget'&&params.targetInfo?.type==='iframe'){sessions.set(params.sessionId,true);void prepare(params.sessionId).catch(()=>{});}
  if(method==='Target.detachedFromTarget')sessions.delete(params.sessionId);
 };
 debug.on('message',message);
 try{
  const {targetInfo}=await debug.sendCommand('Target.getTargetInfo');
  ({sessionId:root}=await debug.sendCommand('Target.attachToTarget',{targetId:targetInfo.targetId,flatten:true}));sessions.set(root,true);await prepare(root);
  while(pending.size)await Promise.all([...pending]);
  const frames=new Map();const visit=(tree,sessionId)=>{if(!tree?.frame)return;frames.set(tree.frame.id,{frame:tree.frame,sessionId});for(const child of tree.childFrames??[])visit(child,sessionId);};
  for(const sessionId of sessions.keys()){const tree=await send(sessionId,'Page.getFrameTree');visit(tree.frameTree,sessionId);}
  const expected=wc.mainFrame.framesInSubtree.map(f=>({frame:f,url:f.url}));
  if(frames.size!==expected.length)throw Error('网页框架仍在变化');
  const values=await Promise.all([...frames.values()].map(async({frame,sessionId})=>{
   const {executionContextId}=await send(sessionId,'Page.createIsolatedWorld',{frameId:frame.id,worldName:'cloustra-handoff-check',grantUniveralAccess:false});
   const result=await send(sessionId,'Runtime.evaluate',{expression,contextId:executionContextId,returnByValue:true,timeout:1000});
   if(result.exceptionDetails||result.result?.type!=='boolean')throw Error('网页内容检查未完成');return result.result.value;
  }));
  if(expected.some(({frame,url})=>frame.detached||frame.url!==url)||wc.mainFrame.framesInSubtree.length!==expected.length)throw Error('网页框架已变化');
  return values;
 }finally{
  closed=true;debug.removeListener('message',message);
  if(root&&!wc.isDestroyed())await debug.sendCommand('Target.detachFromTarget',{sessionId:root}).catch(()=>{});
  if(owned&&!wc.isDestroyed()&&debug.isAttached())debug.detach();
 }
}
