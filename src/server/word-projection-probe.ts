import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {join} from 'node:path';
import {readFile} from 'node:fs/promises';
import {StringDecoder} from 'node:string_decoder';
import type {WordProjection,WordProjectionRequest,WordProjectionUnchanged} from '../shared/word-projection.js';
const failure=(message:string,status=503)=>Object.assign(Error(message),{status});
export class WordProjectionProbe {
 private child?:ChildProcessWithoutNullStreams;
 private sequence=0;
 private pending=new Map<number,{resolve:(value:WordProjection)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
 constructor(private options:{directory:string;projectRoot:string;enabled:boolean;python?:string}){}
 private rpc(action:'snapshot'|'apply',body?:WordProjectionRequest):Promise<WordProjection>{
  if(!this.options.enabled)return Promise.reject(failure('Word 投影实验仅在开发版主机提供。'));
  if(!this.child){
   const child=spawn(this.options.python??'/usr/bin/python3',[join(this.options.projectRoot,'scripts/word-projection-probe/worker.py'),this.options.directory],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONNOUSERSITE:'1'}});this.child=child;let buffer='';const decoder=new StringDecoder('utf8');
   const failed=()=>{if(this.child!==child)return;this.child=undefined;for(const entry of this.pending.values()){clearTimeout(entry.timer);entry.reject(failure('Word 投影连接中断，保留本地修改后重试。'));}this.pending.clear();};
   child.on('error',failed);child.on('close',failed);child.stdin.on('error',failed);child.stderr.on('data',()=>{});
   child.stdout.on('data',(chunk:Buffer)=>{buffer+=decoder.write(chunk);if(Buffer.byteLength(buffer)>8*1024*1024){child.kill();failed();return;}
    for(let at;(at=buffer.indexOf('\n'))>=0;){const line=buffer.slice(0,at);buffer=buffer.slice(at+1);try{const response=JSON.parse(line),entry=this.pending.get(response.id);if(!entry)continue;clearTimeout(entry.timer);this.pending.delete(response.id);if(response.error)entry.reject(failure(String(response.error).slice(0,500),[400,409,413,422].includes(response.status)?response.status:503));else entry.resolve(response.value);}catch{child.kill();failed();return;}}
   });
  }
  return new Promise((resolve,reject)=>{const id=++this.sequence,timer=setTimeout(()=>{this.pending.delete(id);reject(failure('Word 写回尚未确认，本地修改已保留。'));this.child?.kill();},20000);this.pending.set(id,{resolve,reject,timer});this.child!.stdin.write(JSON.stringify({id,action,...(body?{body}:{})})+'\n');});
 }
 snapshot():Promise<WordProjection>;
 snapshot(since:string):Promise<WordProjection|WordProjectionUnchanged>;
 async snapshot(since?:string):Promise<WordProjection|WordProjectionUnchanged>{const value=await this.rpc('snapshot');return since===value.revision?{unchanged:true,revision:value.revision}:value;}
 apply(body:WordProjectionRequest){return this.rpc('apply',body);}
 async source(){await this.snapshot();return readFile(join(this.options.directory,'Word投影测试.docx'));}
 async close(){const child=this.child;this.child=undefined;for(const entry of this.pending.values()){clearTimeout(entry.timer);entry.reject(failure('Word 实验已关闭。'));}this.pending.clear();if(child){child.stdin.end();child.kill();}}
}
