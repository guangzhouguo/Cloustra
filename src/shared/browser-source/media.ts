import type {DailyMediaNativeAction,DailyMediaState} from '../daily-chrome-media.js';
import {SOURCE_MEDIA_WORLD} from './browser-scripts.js';
/** Media worlds are created only under this already-owned debugger target. */
export interface BrowserMediaPort {command(method:string,params?:Record<string,unknown>):Promise<any>;getMuted():Promise<boolean>;setMuted(value:boolean):Promise<unknown>}
export interface OriginalFileMedia {run(action:Exclude<DailyMediaNativeAction,{kind:'list'}>,item:DailyMediaState&{src:string},frameId:string):Promise<unknown>;refresh(items:Array<DailyMediaState&{src:string}>):Promise<void>;dispose():Promise<void>}
export class BrowserSourceMedia {
 private worlds=new Map<string,number>();private owners=new Map<string,{context:number;frameId:string}>();private mutedBefore?:boolean;private closed=false;
 constructor(private port:BrowserMediaPort,private options:{originalContext?:(frameId:string)=>number|undefined;files?:OriginalFileMedia}={}){}
 private get registry(){return this.options.originalContext?'__butlerMediaBytes':'__butlerMediaWorld';}
 private command(method:string,params?:Record<string,unknown>){if(this.closed)throw Error('Media source closed');return this.port.command(method,params);}
 private async evaluate(contextId:number,expression:string){const result=await this.command('Runtime.evaluate',{contextId,expression,returnByValue:true,awaitPromise:true,userGesture:true});if(result.exceptionDetails){const text=String(result.exceptionDetails.exception?.description??'');throw Object.assign(Error('Media element or codec unavailable'),{code:text.includes('encoder failed')?'MEDIA_ENCODER_FAILED':text.includes('Media stream changed')||text.includes('Media element changed')?'DOCUMENT_CHANGED':'MEDIA_UNAVAILABLE'});}return result.result?.value;}
 private public(value:any){if(value?.state){const {src,...state}=value.state;return {...value,state};}if(value?.id){const {src,...state}=value;return state;}return value;}
 async run(action:DailyMediaNativeAction):Promise<any>{
  if(action.kind==='list'){
   const tree=await this.command('Page.getResourceTree'),frames:Array<{id:string;url:string}>=[];const walk=(value:any)=>{if(frames.length>=16)return;if(/^https?:\/\//.test(value.frame?.url??''))frames.push(value.frame);for(const child of value.childFrames??[])walk(child);};walk(tree.frameTree);const live=new Set(frames.map(f=>f.id));for(const id of this.worlds.keys())if(!live.has(id))this.worlds.delete(id);this.owners.clear();const items=[];
   for(const frame of frames){try{let context=this.options.originalContext?this.options.originalContext(frame.id):this.worlds.get(frame.id);if(!context&&this.options.originalContext)continue;if(!context){const world=await this.command('Page.createIsolatedWorld',{frameId:frame.id,worldName:'butler.owned.media'});context=world.executionContextId;await this.evaluate(context!,`globalThis.__butlerMediaWorld??=(${SOURCE_MEDIA_WORLD})();`);this.worlds.set(frame.id,context!);}const list=await this.evaluate(context!,`globalThis.${this.registry}.run({kind:'list'})`);for(const item of list??[]){if(items.length>=8)break;this.owners.set(item.id,{context:context!,frameId:frame.id});items.push(item);}}catch{this.worlds.delete(frame.id);}}
   await this.options.files?.refresh(items);return items;
  }
  const owner=this.owners.get(action.id);if(!owner)throw Object.assign(Error('Media is not owned by this source'),{code:'DOCUMENT_CHANGED'});
  const context=owner.context;
  if(this.options.files){const items=await this.evaluate(context,`globalThis.${this.registry}.run({kind:'list'})`),item=items?.find((i:any)=>i.id===action.id);if(!item)throw Object.assign(Error('Media element changed'),{code:'DOCUMENT_CHANGED'});if(/^https?:\/\//.test(item.src)){if(action.kind==='control')await this.evaluate(context,`globalThis.${this.registry}.run(${JSON.stringify(action)})`);return this.public(await this.options.files.run(action,item,owner.frameId));}}
  if((action.kind==='start'||action.kind==='control'&&action.action.kind==='play')&&this.mutedBefore===undefined){this.mutedBefore=await this.port.getMuted();await this.port.setMuted(true);}
  return this.public(await this.evaluate(context,`globalThis.${this.registry}.run(${JSON.stringify(action)})`));
 }
 async dispose(){if(this.closed)return;try{await this.options.files?.dispose();for(const context of this.worlds.values())await this.evaluate(context,`globalThis.${this.registry}?.dispose();`).catch(()=>{});if(this.mutedBefore!==undefined)await this.port.setMuted(this.mutedBefore).catch(()=>{});}finally{this.closed=true;this.worlds.clear();this.owners.clear();}}
}
