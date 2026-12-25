import {existsSync,realpathSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import type {FriendGrant} from '../../shared/friends.js';
import type {ToolReply} from '../sponsored-codex.js';
interface Executor {run(call:{id:string;tool:string;args:unknown}):Promise<ToolReply>;approvals():Array<{id:string}>;approve(id:string,allowed:boolean):Promise<ToolReply>;setCommandsEnabled(value:boolean):void;cancel(keep?:Set<string>):Promise<void>;close():Promise<void>}
export function validateFriendRoot(root:string){if(!root||!lstatSync(root).isDirectory()||lstatSync(root).isSymbolicLink())throw Error('请选择已有的普通文件夹。');return realpathSync(root);}
export class FriendExecutors {
 private items=new Map<string,Promise<Executor>>();
 private active=new Map<string,{peerId:string;taskId:string}>();
 constructor(private directory:string,private projectRoot:string,private grant:(id:string)=>FriendGrant){}
 async run(peerId:string,taskId:string,call:{id:string;tool:string;args:unknown}){
  const grant=this.grant(peerId);if(!(call.tool==='recipient_command'?grant.commands:grant.files))throw Error('对方尚未授权这项操作。');
  let promise=this.items.get(peerId);if(!promise){promise=this.create(peerId,grant.root);this.items.set(peerId,promise);promise.catch(()=>this.items.delete(peerId));}
  this.active.set(call.id,{peerId,taskId});
  try{const executor=await promise;executor.setCommandsEnabled(this.grant(peerId).commands);const result=executor.run(call);
   for(const approval of executor.approvals())if(approval.id===call.id)void executor.approve(call.id,true);
   return await result;
  }finally{this.active.delete(call.id);}
 }
 private async create(id:string,root:string):Promise<Executor>{
  const source=join(this.projectRoot,'public/agent-share/executor.mjs'),built=join(this.projectRoot,'dist/client/agent-share/executor.mjs');
  const module=await import(/* @vite-ignore */ pathToFileURL(existsSync(source)?source:built).href);
  return new module.LocalExecutor(validateFriendRoot(root),join(this.directory,'executors',id),{authorize:async(call:{tool:string})=>{const current=this.grant(id);if(current.root!==root||!(call.tool==='recipient_command'?current.commands:current.files))throw Error('操作授权已撤回。');}});
 }
 async cancel(id:string,taskId:string){const keep=new Set([...this.active].filter(([,call])=>call.peerId===id&&call.taskId!==taskId).map(([callId])=>callId));await (await this.items.get(id))?.cancel(keep);}
 async reset(id:string){const item=this.items.get(id);this.items.delete(id);await (await item)?.close();}
 async close(){for(const id of this.items.keys())await this.reset(id);}
}
