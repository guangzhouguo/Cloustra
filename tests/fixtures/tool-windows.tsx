import {useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ToolWindowsProvider,ToolWindowsHost,useToolWindows} from '../../src/client/ToolWindows';
import {ToolWindowShell} from '../../src/client/ToolWindowShell';
import {useToolWindowEnvironment} from '../../src/client/tool-window-environment';
import {openToolPopout,returnToolPopout} from '../../src/client/tool-window-popout';
import type {ToolWindowEntry} from '../../src/client/tool-window-state';
import {ToolWindowFrame} from '../../src/client/ToolWindowFrame';
import '../../src/client/styles.css';

let mounts=0;
function Content({entry}:{entry:ToolWindowEntry}) {
 const store=useToolWindows(),environment=useToolWindowEnvironment(),ref=useRef<HTMLElement>(null);
 const [text,setText]=useState(''),[past,setPast]=useState<string[]>([]),[future,setFuture]=useState<string[]>([]),[notice,setNotice]=useState('');
 const [count]=useState(()=>++mounts);
 const [draws,setDraws]=useState(0),framed=new URLSearchParams(location.search).has('frame');
 const open=()=>{store.setPlacement(entry.id,'opening');openToolPopout({id:entry.id,container:ref.current!.closest<HTMLElement>('[data-tool-window-mount]')!,sourceWindow:environment.appWindow,onReturn:()=>store.setPlacement(entry.id,'inline'),onFailure:value=>{setNotice(value);store.setPlacement(entry.id,'inline');}});};
 const body=<section ref={ref} style={framed?{padding:20}:{position:'fixed',left:30,top:80,width:340,padding:20,background:'white',border:'1px solid'}} aria-label="测试工具内容">
  <label>草稿<input value={text} onChange={event=>{setPast(values=>[...values,text]);setFuture([]);setText(event.target.value);}}/></label>
  <button onClick={()=>{if(past.length){setFuture(values=>[text,...values]);setText(past.at(-1)!);setPast(values=>values.slice(0,-1));}}}>撤销</button>
  <button onClick={()=>{if(future.length){setPast(values=>[...values,text]);setText(future[0]);setFuture(values=>values.slice(1));}}}>重做</button>
  {!framed&&<><button onClick={open}>独立打开</button><button onClick={()=>returnToolPopout(entry.id)}>返回网页</button></>}
  <div role="img" aria-label="绘画区域" style={{height:80,border:'1px solid',touchAction:'none'}} onPointerDown={()=>setDraws(value=>value+1)}>画布 {draws}</div>
  <output aria-label="内容挂载次数">{count}</output><output aria-label="承载环境">{environment.document===environment.appWindow.document?'网页内':'独立窗口'}</output><p role="status">{notice}</p>
 </section>;
 return framed?<ToolWindowFrame entry={entry} title={`测试工具 ${entry.request.owner.threadId}`} onRequestClose={()=>store.remove(entry.id)} canDetach>{body}</ToolWindowFrame>:body;
}
function Fixture(){
 const store=useToolWindows();const [background,setBackground]=useState(0);
 useEffect(()=>{store.open({owner:{computerBase:'',threadId:'session-a',sessionTitle:'原会话'},kind:new URLSearchParams(location.search).has('generic')?'new-text':'uw'});},[store]);
 return <><button onClick={()=>setBackground(value=>value+1)}>背景操作 {background}</button><button onClick={()=>{for(const entry of store.getSnapshot())returnToolPopout(entry.id);}}>找回工具</button><button onClick={()=>store.open({owner:{computerBase:'',threadId:'session-b',sessionTitle:'另一会话'},kind:new URLSearchParams(location.search).has('generic')?'new-text':'uw'})}>另一个工具</button><ToolWindowsHost ready renderWindow={entry=><Content entry={entry}/>}/></>;
}
createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).has('butlerToolWindow')?<ToolWindowShell/>:<ToolWindowsProvider><Fixture/></ToolWindowsProvider>);
