import {EventEmitter} from 'node:events';
import {NativeBrowserFrame} from './frame.mjs';
class NativeSession extends EventEmitter {
 constructor(page,sessionId){super();Object.assign(this,{page,sessionId});page.protocolSessions.add(this);}
 async send(method,params){
  if(method!=='Runtime.enable')return this.page.send(this.sessionId,method,params);
  // Electron wrappers share one debugger connection. Runtime was already
  // enabled during page initialization, so a late subscriber (loaded popup)
  // otherwise misses the live contexts that a fresh CDP session would receive.
  const received=new Set(),remember=p=>received.add(p.context.id);
  this.on('Runtime.executionContextCreated',remember);
  try{const result=await this.page.send(this.sessionId,method,params);
   if(this.page.protocolSessions.has(this))for(const value of this.page.contexts.values())if(value.sessionId===this.sessionId&&!received.has(value.id))this.emit('Runtime.executionContextCreated',{context:value.description});
   return result;
  }finally{this.off('Runtime.executionContextCreated',remember);}
 }
 async detach(){this.page.protocolSessions.delete(this);this.removeAllListeners();}
}
/** Each instance is explicitly created by Cloustra, never discovered globally. */
export class NativeBrowserPage extends EventEmitter {
 constructor(context,owned){super();Object.assign(this,{ownerContext:context,owned,wc:owned.view.webContents});this.frameMap=new Map();this.frameContexts=new Map();this.contexts=new Map();this.protocolSessions=new Set();this.targetSessions=new Map([['',{type:'page'}]]);this.bindings=new Map();this.scripts=[];this.closed=false;}
 async initialize(){
  if(this.owned.popup){const end=Date.now()+8000;while(!this.wc.getURL()&&!this.isClosed()&&!this.ownerContext.closed&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,20));if(this.ownerContext.closed||this.isClosed())throw Error('Native website context is closed');}
  else if(!this.wc.getURL())await this.wc.loadURL('about:blank');
  this.wc.setBackgroundThrottling(false);
  if(this.wc.debugger.isAttached())throw Error('Website view already has a protocol owner');this.wc.debugger.attach('1.3');
  this.message=(_event,method,params,sessionId='')=>this.receive(method,params,sessionId);
  this.wc.debugger.on('message',this.message);this.wc.once('destroyed',()=>{this.closed=true;this.emit('close');this.ownerContext.forget(this);});this.wc.on('render-process-gone',()=>this.emit('crash'));
  await this.prepareSession('');const tree=await this.send('','Page.getFrameTree');this.importTree(tree.frameTree,{main:true});return this;
 }
 async prepareSession(sessionId){
  await this.send(sessionId,'Page.enable');
  // Child navigation can arrive before its Runtime context. Install emitters
  // first so the frame's first collector snapshot cannot race a missing binding.
  for(const name of this.bindings.keys())await this.send(sessionId,'Runtime.addBinding',{name});
  for(const script of this.scripts)await this.send(sessionId,'Page.addScriptToEvaluateOnNewDocument',{source:script});
  await this.send(sessionId,'Runtime.enable');
  await this.send(sessionId,'Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true});
  if(sessionId)for(const context of this.frameContexts.values())if(context.sessionId===sessionId)for(const expression of this.scripts)await this.send(sessionId,'Runtime.evaluate',{expression,contextId:context.id,awaitPromise:false});
 }
 importTree(tree,{main=false,parentId}={}){if(!tree?.frame)return;const frame=this.frame(tree.frame.id,parentId??tree.frame.parentId);frame.currentURL=tree.frame.url;if(main)this.rootFrame=frame;for(const child of tree.childFrames??[])this.importTree(child);}
 frame(id,parentId){let frame=this.frameMap.get(id);if(!frame){frame=new NativeBrowserFrame(this,id,parentId);this.frameMap.set(id,frame);}else if(parentId!==undefined)frame.parentId=parentId;return frame;}
 receive(method,p,sessionId){
  if(this.closed||!this.targetSessions.has(sessionId))return;
  if(method==='Target.attachedToTarget'&&p.targetInfo?.type==='iframe'){
   const target={type:'iframe',frameId:p.targetInfo.targetId};this.targetSessions.set(p.sessionId,target);const frame=this.frame(p.targetInfo.targetId),generation=frame.generation??0;frame.sessionId=p.sessionId;
   void this.prepareSession(p.sessionId).then(()=>this.send(p.sessionId,'Page.getFrameTree')).then(tree=>{if(this.closed||this.targetSessions.get(p.sessionId)!==target||this.frameMap.get(frame.id)!==frame||frame.detached||(frame.generation??0)!==generation)return;this.importTree(tree.frameTree,{parentId:frame.parentId});}).catch(()=>{});
  }else if(method==='Target.detachedFromTarget'){this.targetSessions.delete(p.sessionId);for(const [id,value]of this.frameContexts)if(value.sessionId===p.sessionId)this.frameContexts.delete(id);}
  else if(method==='Page.frameAttached')this.frame(p.frameId,p.parentFrameId);
  else if(method==='Page.frameNavigated'){
   const frame=this.frame(p.frame.id,p.frame.parentId);frame.currentURL=p.frame.url;frame.detached=false;frame.sessionId=sessionId;frame.generation=(frame.generation??0)+1;
   if(!p.frame.parentId&&!sessionId)this.rootFrame=frame;this.emit('framenavigated',frame);
  }else if(method==='Page.frameDetached'&&p.reason!=='swap'){
   const frame=this.frameMap.get(p.frameId);if(frame){frame.detached=true;this.frameContexts.delete(frame.id);this.emit('framedetached',frame);this.frameMap.delete(frame.id);}
  }else if(method==='Runtime.executionContextCreated'){
   const value=p.context,frameId=value.auxData?.frameId;if(frameId&&value.auxData?.isDefault){const frame=this.frame(frameId);frame.sessionId=sessionId;const context={id:value.id,sessionId,frame,description:value};this.contexts.set(sessionId+':'+value.id,context);this.frameContexts.set(frameId,context);}
  }else if(method==='Runtime.executionContextDestroyed'){
   const key=sessionId+':'+p.executionContextId,value=this.contexts.get(key);if(value&&this.frameContexts.get(value.frame.id)===value)this.frameContexts.delete(value.frame.id);this.contexts.delete(key);
  }else if(method==='Runtime.executionContextsCleared'){
   for(const [key,value]of this.contexts)if(value.sessionId===sessionId){if(this.frameContexts.get(value.frame.id)===value)this.frameContexts.delete(value.frame.id);this.contexts.delete(key);}
  }else if(method==='Runtime.bindingCalled'){
   const callback=this.bindings.get(p.name),context=this.contexts.get(sessionId+':'+p.executionContextId);if(callback&&context)void Promise.resolve(callback({frame:context.frame},p.payload)).catch(()=>{});
  }
  for(const listener of this.protocolSessions)if(listener.sessionId===sessionId)listener.emit(method,p);
 }
 send(sessionId,method,params={}){if(this.isClosed())return Promise.reject(Error('Website view is closed'));return this.wc.debugger.sendCommand(method,params,sessionId||undefined);}
 session(frame=this.rootFrame){if(frame?.page!==this||frame.isDetached())throw Error('Website frame is not owned');if(frame!==this.rootFrame&&!frame.sessionId)throw Error('Same-process frame uses the parent resource session');return new NativeSession(this,frame.sessionId??'');}
 async exposeBinding(name,callback){if(this.bindings.has(name))throw Error('Website binding already registered');this.bindings.set(name,callback);for(const sessionId of this.targetSessions.keys())await this.send(sessionId,'Runtime.addBinding',{name});}
 async addInitScript({content}){this.scripts.push(content);for(const sessionId of this.targetSessions.keys())await this.send(sessionId,'Page.addScriptToEvaluateOnNewDocument',{source:content});}
 context(){return this.ownerContext;}
 mainFrame(){return this.rootFrame;}
 frames(){return [...this.frameMap.values()].filter(frame=>!frame.isDetached());}
 url(){return this.wc.getURL();}
 isClosed(){return this.closed||this.wc.isDestroyed();}
 viewportSize(){const {width,height}=this.owned.view.getBounds();return{width:Math.max(1,width),height:Math.max(1,height)};}
 async setViewportSize(size){if(this.owned.tab)this.owned.tab.nativeViewport={...size};const bounds=this.owned.view.getBounds();this.owned.view.setBounds({...bounds,...size});}
 async close(){if(!this.isClosed())await this.owned.close();}
}
