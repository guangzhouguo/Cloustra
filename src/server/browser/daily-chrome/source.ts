import {randomUUID} from 'node:crypto';
import {ChromeCollectorModel} from '../chrome/collector-model.js';
import type {ChromeSourcePort} from '../chrome/source.js';
import type {DailyChromeEvent,DailyChromeCommand} from '../../../shared/daily-chrome.js';
import {DailyChromeResources} from './resources.js';
import {browserError} from '../network.js';
import {DailyChromePreview} from './preview.js';
export class DailyChromeSource {
 viewport?:{width:number;height:number};
 readonly resources=new DailyChromeResources();private protocolListeners=new Set<(method:string,params:any)=>void>();private listeners=new Set<()=>void>();private sourceDocumentId?:string;private mainRequest='';private active=true;
 private recoveryTimer?:ReturnType<typeof setTimeout>;private recoveryGeneration=0;private recoveryAttempts=0;private recovering=false;
 private cancelRecovery(resetBudget=false){clearTimeout(this.recoveryTimer);this.recoveryTimer=undefined;this.recoveryGeneration++;this.recovering=false;if(resetBudget)this.recoveryAttempts=0;}
 private recoverStructure(){
  if(!this.active||this.recovering||!this.sourceDocumentId||this.recoveryAttempts>=2)return;
  const generation=this.recoveryGeneration,documentId=this.sourceDocumentId;this.recovering=true;this.recoveryAttempts++;
  // A missing or rejected delta must not strand the phone on a loading skeleton.
  // Re-read only; never replay the click/input that preceded the failure.
  this.recoveryTimer=setTimeout(()=>{
   if(!this.active||generation!==this.recoveryGeneration||documentId!==this.sourceDocumentId)return;
   this.recoveryTimer=setTimeout(()=>{if(generation!==this.recoveryGeneration)return;this.recovering=false;this.recoverStructure();},5000);
   void this.command({kind:'resync'}).catch(()=>{/* The bounded timer retries once. */});
  },250);
 }
 state={documentId:randomUUID() as string,url:'about:blank',title:'新标签',loading:false,error:undefined as string|undefined};
 capture=new ChromeCollectorModel(this.state.documentId);
 preview=new DailyChromePreview(this.state.documentId);
 constructor(readonly id:string,readonly owner:string,private port:ChromeSourcePort){}
 onProtocol(fn:(method:string,params:any)=>void){this.protocolListeners.add(fn);return()=>this.protocolListeners.delete(fn);}
 subscribe(fn:()=>void){this.listeners.add(fn);return()=>this.listeners.delete(fn);}
 private wake(){for(const fn of [...this.listeners])fn();}
 accept(event:DailyChromeEvent){if(!this.active)return;
  try{
   if(event.kind==='protocol')for(const listener of this.protocolListeners)listener(event.method,event.params);
   if(event.kind==='network.response'&&event.mainDocument&&this.mainRequest!==JSON.stringify([event.requestId,event.url,event.loaderId])){this.cancelRecovery(true);const documentId=this.mainRequest?randomUUID():this.state.documentId;this.mainRequest=JSON.stringify([event.requestId,event.url,event.loaderId]);this.state={documentId,url:event.url,title:'正在打开…',loading:true,error:undefined};this.sourceDocumentId=undefined;this.capture=new ChromeCollectorModel(this.state.documentId);this.resources.clear();this.preview.dispose();this.preview=new DailyChromePreview(this.state.documentId);}
   this.resources.accept(event);
   if(!['source.styles','source.frame'].includes(event.kind)||'documentId'in event&&event.documentId===this.sourceDocumentId)this.preview.accept(event,this.resources);
   if(event.kind==='source.navigation'){if(this.sourceDocumentId!==event.documentId)this.cancelRecovery();if(this.sourceDocumentId&&this.sourceDocumentId!==event.documentId){this.state.documentId=randomUUID();this.capture=new ChromeCollectorModel(this.state.documentId);this.resources.clear();this.preview.dispose();this.preview=new DailyChromePreview(this.state.documentId);}this.sourceDocumentId=event.documentId;this.state.url=event.url;}
   else if(event.kind==='source.initial'&&event.documentId===this.sourceDocumentId){this.capture.install(event.data);const snapshot=this.capture.snapshot();this.state.title=snapshot.title||this.state.title;this.state.url=snapshot.url;this.state.error=undefined;this.cancelRecovery();}
   else if(event.kind==='source.delta'&&event.documentId===this.sourceDocumentId&&!this.recovering){this.capture.receive(event.data);const meta=this.capture.metadata;this.state.url=meta.url;this.state.title=meta.title.slice(0,4096);}
   else if(event.kind==='source.metadata'){this.state.title=event.title||this.state.title;this.state.url=event.url;this.state.loading=event.loading;if(event.viewport)this.viewport=event.viewport;}
   else if(event.kind==='source.error')this.state.error=event.message;
   else if(event.kind==='source.closed'){this.cancelRecovery();this.active=false;this.state.error='对应源标签已关闭。';}
  }catch{this.state.error='源网页结构需要重新读取。';if(event.kind==='source.initial'||event.kind==='source.delta'||event.kind==='source.frame')this.recoverStructure();}
  this.wake();
 }
 get closed(){return !this.active;}
 get nativeDocumentId(){return this.sourceDocumentId;}
 snapshot(){return {...this.capture.snapshot(),...(!this.capture.version?{url:this.state.url,title:this.state.title}:{}),projection:{localScroll:true,canonical:this.capture.version>0,...(this.preview.styleSequence?{styleSequence:this.preview.styleSequence}:{})}};}
 changes(after:number){return this.capture.changes(after);}
 command(command:DailyChromeCommand,options:{requestId?:string;beforeDispatch?:()=>void}={}){options.beforeDispatch?.();if(!this.active)throw browserError('源标签已关闭。',410);return this.port.call(this.owner,this.id,command,options);}
 async evaluate<T>(expression:string,options:{beforeDispatch?:()=>void}={}){const value=await this.command({kind:'protocol',method:'Runtime.evaluate',params:{expression,returnByValue:true,awaitPromise:true}},options) as {result?:{value?:T};exceptionDetails?:unknown};if(value?.exceptionDetails)throw browserError('网页节点或文档已变化，请重新读取。',409);return value?.result?.value as T;}
 dispose(){this.cancelRecovery();this.active=false;this.resources.clear();this.preview.dispose();this.wake();this.listeners.clear();this.protocolListeners.clear();}
}
