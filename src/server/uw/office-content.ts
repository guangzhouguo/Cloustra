import { spawn } from 'node:child_process';
import { resolve,toNamespacedPath } from 'node:path';
import { z } from 'zod';
import type { UwOfficeContent } from '../../shared/uw-documents.js';
import type { OfficeKind } from './office-preview.js';
import {officeSaveSchema} from '../../shared/remote/documents.js';
export {officeSaveSchema} from '../../shared/remote/documents.js';
const failure=(status:number,message:string)=>Object.assign(new Error(message),{status});
const toolPath=(path:string)=>process.platform==='win32'&&/^[a-z]:[\\/]/i.test(path)&&path.length>=248?toNamespacedPath(path):path;
export async function officeContentWorker<T>(python:string,request:{action:'read'|'save';input:string;kind:OfficeKind;output?:string;changes?:unknown[]},worker=resolve('scripts/uw-office-worker.py')):Promise<T>{
  return new Promise((accept,reject)=>{
    // Both JSON pipes use UTF-8, independent of the Windows parent code page.
    const child=spawn(python,[worker],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONNOUSERSITE:'1',PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8'}});
    let settled=false,size=0;const output:Buffer[]=[];
    const finish=(error?:Error,result?:T)=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):accept(result!);};
    const timer=setTimeout(()=>{child.kill('SIGKILL');finish(failure(503,'Office 原文处理超时，请拆分文件后重试。'));},15000);
    child.on('error',()=>finish(failure(503,'Office 原文编辑组件无法启动。')));
    child.stdout.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>8*1024*1024){child.kill('SIGKILL');finish(failure(413,'Office 原文内容过多。'));}else output.push(chunk);});
    child.stderr.on('data',()=>{});child.stdin.on('error',()=>{});
    child.on('close',()=>{try{const parsed=JSON.parse(Buffer.concat(output).toString('utf8'));if(!parsed.ok)finish(failure(parsed.status??422,parsed.error??'Office 原文处理失败。'));else finish(undefined,parsed.result as T);}catch{finish(failure(422,'Office 原文处理失败。'));}});
    child.stdin.end(JSON.stringify({...request,input:toolPath(request.input),...(request.output?{output:toolPath(request.output)}:{})}));
  });
}
export async function readOfficeContent(python:string,input:string,kind:OfficeKind,revision:number,worker?:string):Promise<UwOfficeContent>{
  const result=await officeContentWorker<Omit<UwOfficeContent,'revision'|'notice'>>(python,{action:'read',input,kind},worker);
  const content={...result,revision,notice:kind==='xlsx'?'保留工作表和单元格样式；公式将由 Excel 打开时重新计算，PDF 预览由本机组件计算。共享和数组公式请在 Excel 中修改。':'保留段落或文本框样式；修改段落内的文字会统一使用首个文字样式。源文件编辑后重新生成预览，旧页批注保留在上一版本。'};
  // The subprocess limit includes a different wrapper. Bound the final UTF-8
  // presentation too, reserving the unchanged direct envelope overhead.
  if(Buffer.byteLength(JSON.stringify(content),'utf8')>8*1024*1024-1024)throw failure(413,'Office 原文内容过多，请下载原文件后编辑。');
  return content;
}
