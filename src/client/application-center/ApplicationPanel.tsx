import {uiText} from '../language';
import {Component,lazy,Suspense,useState,type ReactNode} from 'react';
import {ToolWindowFrame} from '../ToolWindowFrame';
import {useToolWindows} from '../ToolWindows';
import type {ToolWindowEntry} from '../tool-window-state';

interface PanelProps {pluginId:string;entry:ToolWindowEntry;ready:boolean}

function UnavailablePanel({entry}:{entry:ToolWindowEntry}){
 const store=useToolWindows();
 return <ToolWindowFrame entry={entry} title={entry.documentTab?.title??uiText('应用面板')} canDetach={false} onRequestClose={()=>store.remove(entry.id)}>
  <p role="alert">{uiText('此应用面板暂时无法打开。')}</p>
 </ToolWindowFrame>;
}

// Load the catalog only when a panel is first requested. Chunk and renderer errors
// are both contained by the individual panel's boundary.
const RegisteredPanel=lazy(async()=>{
 const {applicationRegistry}=await import('./catalog');
 function PanelContent({pluginId,entry,ready}:PanelProps){
  // Keep the mounted editor available to save and close after an uninstall.
  const [Panel]=useState(()=>applicationRegistry.get(pluginId)?.renderPanel);
  return Panel?<Panel entry={entry} ready={ready}/>:<UnavailablePanel entry={entry}/>;
 }
 return {default:PanelContent};
});

/** A failing plugin must not unmount the other open documents and their drafts. */
class PanelBoundary extends Component<{children:ReactNode;fallback:ReactNode},{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 render(){return this.state.failed?this.props.fallback:this.props.children;}
}

export function ApplicationPanel(props:PanelProps){
 return <PanelBoundary fallback={<UnavailablePanel entry={props.entry}/>}>
  <Suspense fallback={<p role="status">{uiText('正在打开应用…')}</p>}><RegisteredPanel {...props}/></Suspense>
 </PanelBoundary>;
}
