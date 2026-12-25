import {uiText} from './language';
import {sessionFileTarget} from './session-file-target';
import {useContext} from 'react';
import {UwDocumentScope} from './uw-document-client';
interface Change {path:string;before:string|null;after:string|null}
/** Trim only identical prefix/suffix lines; never label unchanged text as additions. */
export function changeExcerpt(before:string|null,after:string|null){
 const a=before?.split('\n')??[],b=after?.split('\n')??[];let start=0,end=0;
 while(start<a.length&&start<b.length&&a[start]===b[start])start++;
 while(end<a.length-start&&end<b.length-start&&a[a.length-1-end]===b[b.length-1-end])end++;
 const from=Math.max(0,start-3),toA=Math.min(a.length,a.length-end+3),toB=Math.min(b.length,b.length-end+3);
 return {start:from+1,before:before===null?'（原文件不存在）':a.slice(from,toA).join('\n'),after:after===null?'（文件已删除）':b.slice(from,toB).join('\n'),trimmed:from>0||toA<a.length||toB<b.length};
}
export function AgentFileChanges({files}:{files:Change[]}){
 const threadId=useContext(UwDocumentScope);
 return <section className="agent-file-changes" aria-label={uiText('本次文件修改')}><h4>{uiText('修改了 ')}{files.length}{uiText(' 个文件')}</h4>{files.map((file,index)=>{
  const snippet=changeExcerpt(file.before,file.after);
  return <details key={file.path+index}><summary {...sessionFileTarget(threadId,{path:file.path})}><code>{file.path}</code> · {file.before===null?uiText('新增'):file.after===null?uiText('删除'):uiText('修改')}</summary>
   <p className="orchestration-muted">{uiText('从第 ')}{snippet.start}{uiText(' 行起')}{snippet.trimmed?uiText('，省略相同的前后文'):''}。</p>
   <div className="agent-change-excerpt"><div><h5>{uiText('修改前')}</h5><pre>{snippet.before}</pre></div><div><h5>{uiText('修改后')}</h5><pre>{snippet.after}</pre></div></div>
   {snippet.trimmed&&<details><summary>{uiText('完整文件内容')}</summary><h5>{uiText('修改前')}</h5><pre>{file.before??uiText('（原文件不存在）')}</pre><h5>{uiText('修改后')}</h5><pre>{file.after??uiText('（文件已删除）')}</pre></details>}
  </details>;
 })}</section>;
}
