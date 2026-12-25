import {spawn} from 'node:child_process';
import {join,resolve} from 'node:path';
import {z} from 'zod';
const failure=(status:number,message:string)=>Object.assign(Error(message),{status});
export const notabilityKind=(name:string):'note'|'ntb'|undefined=>/\.note$/i.test(name)?'note':/\.ntb$/i.test(name)?'ntb':undefined;
const report=z.object({kind:z.enum(['note','ntb']),warnings:z.array(z.string().max(500)).max(10)}).strict();
/** Only one bounded import subprocess at a time. Page reads use the existing PDF cache. */
let active=false;
export async function convertNotability(input:string,directory:string,python:string,options:{worker?:string;converter?:string;timeoutMs?:number}={}){
 if(active)throw failure(429,'正在转换另一份 Notability 笔记，请稍后重试。');active=true;
 const output=join(directory,'notability-preview.pdf');
 try{
  const value=await new Promise<unknown>((accept,reject)=>{
   const child=spawn(python,[options.worker??resolve('scripts/notability/worker.py')],{windowsHide:true,detached:process.platform!=='win32',stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONNOUSERSITE:'1',PYTHONDONTWRITEBYTECODE:'1'}});
   const chunks:Buffer[]=[];let bytes=0,settled=false;
   const stop=()=>{try{if(process.platform!=='win32'&&child.pid)process.kill(-child.pid,'SIGKILL');else child.kill('SIGKILL');}catch{}};
   const finish=(error?:Error,result?:unknown)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):accept(result);};
   const timer=setTimeout(()=>{stop();finish(failure(503,'Notability 转换超时，请拆分笔记或使用 PDF 导出。'));},options.timeoutMs??45000);
   child.on('error',()=>finish(failure(503,'文档编辑组件暂不可用。请在主机上打开「功能状态」，点击「重新检测」。')));
   child.stdout.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>64000){stop();finish(failure(413,'Notability 转换结果过大。'));}else chunks.push(chunk);});
   child.stderr.on('data',()=>{});child.stdin.on('error',()=>{});
   child.on('close',()=>{if(settled)return;try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!value.ok)finish(failure(422,typeof value.error==='string'?value.error:'Notability 文件无法转换。'));else finish(undefined,value.result);}catch{finish(failure(422,'Notability 文件无法转换，请使用 PDF 导出。'));}});
   child.stdin.end(JSON.stringify({input,output,converter:options.converter??process.env.BUTLER_NOTABILITY_CONVERTER??resolve('.local/notability/bin/notability-convert')}));
  });
  return {path:output,...report.parse(value)};
 }finally{active=false;}
}
