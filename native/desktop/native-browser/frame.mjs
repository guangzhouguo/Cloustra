const expression=(value,arg)=>typeof value==='function'?`(${value.toString()})(${arg===undefined?'undefined':JSON.stringify(arg)})`:value;
const check=result=>{if(result.exceptionDetails)throw Error('Website frame evaluation failed');return result.result?.value;};
export class NativeBrowserFrame {
 constructor(page,id,parentId){Object.assign(this,{page,id,parentId,detached:false,currentURL:'about:blank'});}
 url(){return this.currentURL;}
 parentFrame(){return this.parentId?this.page.frameMap.get(this.parentId)??null:null;}
 isDetached(){return this.detached||this.page.isClosed();}
 async execution(){const deadline=Date.now()+8000;while(!this.isDetached()&&Date.now()<deadline){const context=this.page.frameContexts.get(this.id);if(context)return context;await new Promise(resolve=>setTimeout(resolve,20));}throw Error('Website frame context changed');}
 async evaluate(value,arg){const context=await this.execution();return check(await this.page.send(context.sessionId,'Runtime.evaluate',{expression:expression(value,arg),contextId:context.id,returnByValue:true,awaitPromise:true}));}
 async waitForLoadState(_state,{timeout=10000}={}){const end=Date.now()+timeout;while(Date.now()<end&&!this.isDetached()){try{if(await this.evaluate(()=>document.readyState!=='loading'))return;}catch{}await new Promise(resolve=>setTimeout(resolve,25));}throw Error('Website frame load timed out');}
 async frameElement(){const parent=this.parentFrame();if(!parent)throw Error('Main frame has no owner element');const context=await parent.execution(),owner=await this.page.send(context.sessionId,'DOM.getFrameOwner',{frameId:this.id}),resolved=await this.page.send(context.sessionId,'DOM.resolveNode',{backendNodeId:owner.backendNodeId,executionContextId:context.id}),objectId=resolved.object?.objectId;if(!objectId)throw Error('Frame owner changed');let disposed=false;const send=(method,params)=>{if(disposed)throw Error('Frame owner released');return this.page.send(context.sessionId,method,params);};return{
  evaluate:async(value,arg)=>check(await send('Runtime.callFunctionOn',{objectId,functionDeclaration:`function(value){return (${value.toString()})(this,value);}`,arguments:[arg===undefined?{}:{value:arg}],returnByValue:true,awaitPromise:true})),
  scrollIntoViewIfNeeded:()=>send('DOM.scrollIntoViewIfNeeded',{backendNodeId:owner.backendNodeId}),
  dispose:async()=>{if(disposed)return;disposed=true;await this.page.send(context.sessionId,'Runtime.releaseObject',{objectId}).catch(()=>{});},
 };}
}
