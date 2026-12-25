import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {AgentTaskArtifacts} from '../../src/client/AgentTaskArtifacts';
import type {AgentTaskEvidence} from '../../src/shared/agent-task';
import '../../src/client/styles.css';

const report='# 功能检查报告\n\n已交付的完整报告可以直接阅读。\n\n## 检查结果\n\n| 功能 | 结论 |\n| --- | --- |\n| 内嵌阅读 | 正常 |\n\n```ts\nconst result = "'+ 'long_value_'.repeat(70)+'";\n```\n\n[说明](https://docs.example.invalid/readme)\n\n![远程图片](https://image.example.invalid/tracker.png)\n\n[不安全链接](javascript:alert(1))\n\n<img src="https://image.example.invalid/html.png" onerror="window.artifactScriptRan=true">\n<script>window.artifactScriptRan=true</script>\n\n<iframe src="https://image.example.invalid/frame"></iframe>\n\n'+Array.from({length:25},(_,i)=>'第 '+(i+1)+' 条检查记录：保留原文。').join('\n\n');
const second='# 第二份文档\n\n另外一份完整报告。\n\n| '+Array.from({length:12},(_,i)=>'列 '+i).join(' | ')+' |\n| '+Array.from({length:12},()=>'---').join(' | ')+' |\n| '+Array.from({length:12},()=>'very_long_table_cell').join(' | ')+' |';
function Fixture(){
 const params=new URLSearchParams(location.search),[version,setVersion]=useState(0);
 const files=params.has('empty')?[]:params.has('deleted')?[{path:'deleted.md',before:'# 已删除的旧内容',after:null}]:[{path:'docs/main-features-review.md',before:null,after:version?'# 当前版本报告\n\n已更新正文。':report},...(params.has('multiple')?[{path:'docs/second.MARKDOWN',before:null,after:second},{path:'deleted.md',before:'# 已删除的旧内容',after:null},{path:'src/not-a-document.ts',before:null,after:'export const value=1;'}]:[])];
 const evidence:AgentTaskEvidence={files,tests:[],treeHash:'test-tree',verified:!params.has('unverified'),truncated:params.has('truncated')};
 return <main style={{maxWidth:860,margin:'24px auto',padding:16,boxSizing:'border-box'}}><h1>任务交付结果</h1><AgentTaskArtifacts evidence={evidence}/><button onClick={()=>setVersion(v=>v+1)}>更新已保存内容</button></main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
