import {uiText} from './language';
import {useEffect} from 'react';
import {TOOL_WINDOW_READY,toolWindowBuild,validToolWindowId} from './tool-window-popout';
export function ToolWindowShell(){
 const values=new URLSearchParams(window.location.search).getAll('butlerToolWindow'),id=values.length===1?values[0]:null;
 const valid=validToolWindowId(id)&&!!window.opener;
 useEffect(()=>{
  if(!valid)return;
  try{window.opener.postMessage({type:TOOL_WINDOW_READY,id,build:toolWindowBuild},window.location.origin);}catch{/* Cross-container browsers keep the original window usable. */}
 },[id,valid]);
 return <main className="tool-window-shell"><p role="status">{valid?uiText('正在接续原窗口…'):uiText('请从原云舱窗口独立打开工具。')}</p><small>{uiText('请保持原云舱页面开启。')}</small></main>;
}
