import type {Page} from 'playwright-core';
import {CHROME_RENDER_LIMITS,type ChromeRenderAction} from '../../../shared/chrome-render.js';
import {ChromeRenderCapture} from './render-capture.js';
import {ChromeRenderFrames} from './render-session.js';
import {browserError} from '../network.js';
/** A view owns capture/retention, never Chrome login or the tab itself. */
export class ChromeRenderView {
 readonly frames=new ChromeRenderFrames();private capture?:ChromeRenderCapture;private closed=false;private timer?:ReturnType<typeof setTimeout>;private error?:Error;private down=false;private releasing?:Promise<void>;private readers=0;
 private constructor(private page:Page,private onIdle:()=>void){}
 static async attach(page:Page,options:{width:number;height:number;onIdle:()=>void;assertActive?:()=>void}){const view=new ChromeRenderView(page,options.onIdle);try{view.capture=await ChromeRenderCapture.attach(page,{...options,onFrame:(frame,bytes)=>{if(!view.closed){view.error=undefined;view.frames.offer(frame,bytes);}},onInvalidated:()=>view.frames.invalidate(),onError:error=>{view.error=error;view.frames.invalidate();}});view.touch();return view;}catch(error){await view.dispose();throw error;}}
 touch(){if(this.closed)throw browserError('网页视图已暂停。',409);clearTimeout(this.timer);this.timer=setTimeout(()=>{this.onIdle();void this.dispose();},CHROME_RENDER_LIMITS.idleMs);this.timer.unref?.();}
 private check(){this.touch();if(this.error)throw this.error;}
 async next(after:string|undefined,signal:AbortSignal,waitMs:number){this.check();if(this.readers>=2)throw browserError('画面读取过多。',429);this.readers++;try{const value=await this.frames.next(after,signal,waitMs);this.check();return value;}finally{this.readers--;}}
 chunk(id:string,offset:number){this.check();return this.frames.chunk(id,offset);}
 presented(id:string){this.check();this.frames.presented(id);}
 async validate(action:ChromeRenderAction,frameId:string,viewportId:string){
  this.check();const frame=this.frames.reference(frameId),viewport=this.capture!.viewport;if(frame.viewportId!==viewportId||viewport.viewportId!==viewportId)throw browserError('页面尺寸已改变，请核对新画面。',409);
  const points=action.kind==='gesture'?action.points:'x'in action?[action]:[];
  if(points.length){if(points.some(p=>p.x<0||p.y<0||p.x>=frame.width||p.y>=frame.height))throw browserError('网页坐标超出范围。',400);const actual=await this.capture!.layout();if(actual.scrollX!==frame.scrollX||actual.scrollY!==frame.scrollY)throw browserError('网页已滚动，请核对新画面。',409);}
 }
 async apply(action:ChromeRenderAction,assertActive:()=>void=()=>{},viewportId?:string){
  const check=()=>{assertActive();this.check();if(viewportId&&this.capture?.viewport.viewportId!==viewportId)throw browserError('页面尺寸已改变，请核对新画面。',409);};
  try{check();switch(action.kind){
   case 'gesture':{const deadline=Date.now()+CHROME_RENDER_LIMITS.gestureMs,live=()=>{check();if(Date.now()>deadline)throw browserError('手势执行超时，请核对网页。',408);};await this.page.mouse.move(action.points[0].x,action.points[0].y);live();this.down=true;await this.page.mouse.down();for(const p of action.points.slice(1)){live();await this.page.mouse.move(p.x,p.y);}live();await this.page.mouse.up();this.down=false;break;}
   case 'click':case 'pointerDown':await this.page.mouse.move(action.x,action.y);check();this.down=true;await this.page.mouse.down();if(action.kind==='click'){check();this.down=false;await this.page.mouse.up();}break;
   case 'pointerMove':await this.page.mouse.move(action.x,action.y);break;
   case 'pointerUp':await this.page.mouse.move(action.x,action.y);check();this.down=false;await this.page.mouse.up();break;
   case 'pointerCancel':await this.releasePointer();check();break;
   case 'wheel':await this.page.mouse.wheel(action.deltaX,action.deltaY);break;
   case 'text':await this.page.keyboard.insertText(action.value);break;
   case 'key':await this.page.keyboard.press(action.key);break;
   case 'viewport':await this.releasePointer();check();await this.capture!.resize(action.width,action.height,()=>{assertActive();this.check();});break;
   default:throw browserError('该操作应通过标签导航执行。',400);
  }}catch(error){await this.releasePointer();throw error;}
 }
 async releasePointer(){if(this.releasing)return this.releasing;if(!this.down)return;this.down=false;
  // CDP can expose closed shadow roots, whose pointer capture is invisible to document selectors.
  const releasing=(async()=>{for(const frame of this.page.frames()){
   if(frame.isDetached())continue;let cdp;
   try{cdp=await this.page.context().newCDPSession(frame);const {root}=await cdp.send('DOM.getDocument',{depth:-1,pierce:true}),roots:number[]=[];
    const visit=(node:typeof root)=>{if(node.nodeType===9||node.shadowRootType)roots.push(node.backendNodeId);for(const child of node.children??[])visit(child);for(const shadow of node.shadowRoots??[])visit(shadow);if(node.contentDocument)visit(node.contentDocument);};visit(root);
    for(const backendNodeId of roots){const {object}=await cdp.send('DOM.resolveNode',{backendNodeId});if(!object.objectId)continue;try{const result=await cdp.send('Runtime.callFunctionOn',{objectId:object.objectId,functionDeclaration:'function(){for(const node of this.querySelectorAll("*"))if(node.hasPointerCapture(1))node.releasePointerCapture(1);}',returnByValue:true});if(result.exceptionDetails)throw Error('网页指针捕获未能取消。');}finally{await cdp.send('Runtime.releaseObject',{objectId:object.objectId});}}
   }catch(error){if(!frame.isDetached()&&!this.page.isClosed())throw error;}finally{await cdp?.detach().catch(()=>{});}
  }if(!this.page.isClosed()){await this.page.mouse.move(-1,-1);await this.page.mouse.up();}})().catch(error=>{if(!this.page.isClosed())throw error;});this.releasing=releasing;try{await releasing;}finally{if(this.releasing===releasing)this.releasing=undefined;}
 }
 async dispose(){if(this.closed)return;this.closed=true;clearTimeout(this.timer);this.frames.dispose();await this.releasePointer().catch(()=>{});await this.capture?.dispose();this.capture=undefined;}
}
