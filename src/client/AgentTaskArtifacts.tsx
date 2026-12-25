import {uiText} from './language';
import {Component,lazy,Suspense,useState,type ReactNode} from 'react';
import type {AgentTaskEvidence} from '../shared/agent-task';
import './agent-task-artifacts.css';

const TextFilePreview=lazy(()=>import('./TextFileEditor').then(module=>({default:module.TextFilePreview})));

class ArtifactPreviewBoundary extends Component<{children:ReactNode;text:string},{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 render(){return this.state.failed?<div className="agent-artifact-fallback"><p role="status">{uiText('格式化预览暂不可用，以下为文档原文。')}</p><pre>{this.props.text||uiText('（空文件）')}</pre></div>:this.props.children;}
}

/** Read only the complete file text already present in the task's public evidence. */
export function AgentTaskArtifacts({evidence}:{evidence:AgentTaskEvidence}){
 const [selected,setSelected]=useState('');
 const files=evidence.files.filter((file):file is typeof file&{after:string}=>/\.(?:md|markdown)$/i.test(file.path)&&file.after!==null);
 const file=files.find(value=>value.path===selected)??files[0];
 if(!file)return null;
 return <section className="agent-task-artifacts" aria-label={uiText('交付文档')}>
  <header><h4>{uiText('交付文档')}</h4><span className="agent-artifact-status">{uiText('只读')}</span></header>
  {files.length>1?<label className="agent-artifact-selector">{uiText('选择文档')}<select aria-label={uiText('交付文档选择')} value={file.path} onChange={event=>setSelected(event.target.value)}>{files.map((value,index)=><option key={value.path+index} value={value.path}>{value.path}</option>)}</select></label>:<p className="agent-artifact-path"><code>{file.path}</code></p>}
  {!evidence.verified&&<p className="agent-artifact-notice" role="status">{uiText('产物尚未核验；这里显示已保存的文档内容，不代表已通过验收。')}</p>}
  {evidence.truncated&&<p className="agent-artifact-notice" role="status">{uiText('部分交付文件未包含在当前页面；此处仅能阅读已取得的文档。')}</p>}
  <div className="agent-artifact-reader" role="region" aria-label={uiText('文档正文 ')+file.path} tabIndex={0}>
   <ArtifactPreviewBoundary key={file.path} text={file.after}><Suspense fallback={<p role="status">{uiText('正在打开文档…')}</p>}><TextFilePreview text={file.after} markdown/></Suspense></ArtifactPreviewBoundary>
  </div>
 </section>;
}
