import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {EditorView} from '@codemirror/view';
import {ScriptTextEditor} from '../../src/client/ScriptTextEditor';
import {MarkdownFileContent} from '../../src/client/MarkdownFileContent';
import '../../src/client/text-file-editor.css';
import '../../src/client/styles.css';
const initial=String.raw`# 恒星振荡

**加粗**与*倾斜*，原文应保留。

行内 \(x^2\)。

\[\boldsymbol\xi=\sum_a c_a\boldsymbol\xi_a.\]

| 名称 | 值 |
| --- | --- |
| 振幅 | $a_\phi$ |

- 列表内容

\`\`\`tex
\[literal\]
\`\`\`

![图片](https://example.com/tracker.png)

最后一行`.replaceAll('\\`','`');
function Fixture(){
 const [text,setText]=useState(initial),[mode,setMode]=useState<'rich'|'source'>('rich'),[readOnly,setReadOnly]=useState(false);
 return <><nav><button onClick={()=>setMode('rich')}>正文</button><button onClick={()=>setMode('source')}>源码</button><button onClick={()=>setReadOnly(value=>!value)}>切换只读</button></nav><div style={{height:'700px',display:'flex',minWidth:0}}><ScriptTextEditor name="research.md" text={text} readOnly={readOnly} markdownMode={mode} onChange={setText} onSave={()=>{}}/></div>{location.search.includes('compare')&&<div className="text-file-preview"><MarkdownFileContent text={text}/></div>}<output id="source-value" hidden>{text}</output></>;
}
window.addEventListener('fixture-scroll-to-markdown',event=>{
 const element=document.querySelector<HTMLElement>('.cm-editor');
 const view=element&&EditorView.findFromDOM(element);
 const at=(event as CustomEvent<number>).detail;
 view?.dispatch({effects:EditorView.scrollIntoView(at,{y:'center'})});
});
createRoot(document.getElementById('root')!).render(<Fixture/>);
