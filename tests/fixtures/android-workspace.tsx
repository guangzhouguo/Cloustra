import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import type {AppWorkspaceDirectory,AppWorkspaceSession} from '../../src/shared/agent-workspace';
import {AndroidWorkspace} from '../../src/client/AndroidWorkspace';
import {AccountWorkspaceGate} from '../../src/client/AccountDevices';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';

const projects=['设计部','资料室'].map((name,i)=>({id:'p'+i,name,roots:[],nativeProjectId:null}));
function session(id:string,title:string,projectId:string,day:string,archived=false):AppWorkspaceSession{
  return {id,title,projectId,cwd:'',nativeThreadId:null,agent:'codex',collaboration:'execute_reply',archived,updatedAt:day,summary:null};
}
const directory:AppWorkspaceDirectory={projects,sessions:[session('a','封面排版','p0','2026-11-19T15:00:00Z'),session('b','周报草稿','p1','2026-11-20T08:00:00Z'),session('c','旧稿','p1','2026-11-21T00:00:00Z',true)],sync:{available:true,note:''},observedAt:''};
if(new URLSearchParams(location.search).has('longLists')){
 directory.sessions=projects.flatMap(project=>Array.from({length:43},(_,i)=>{
  const n=String(i+1).padStart(2,'0');
  return session(project.id+'-'+n,project.name+'会话'+n,project.id,'2026-11-19T15:00:00Z');
 }));
}

function Fixture(){
 const [destination,setDestination]=useState('');
 const [data,setData]=useState(directory);
 const openSession=(session:AppWorkspaceSession)=>{
  setDestination(session.title);
  if(new URLSearchParams(location.search).has('reorder')){
   setData({...directory,sessions:directory.sessions.map(s=>s.id==='p1-43'?{...s,updatedAt:'2026-11-20T09:00:00Z'}:s)});
  }
 };
 return <div className="workspace-shell cloustra-workspace android-workspace"><AndroidWorkspace detail={!!destination} detailTitle={destination} backToList={()=>setDestination('')}
   directory={data} directoryError="" ready host="工作电脑" refresh={()=>{}} unread={s=>s.id==='b'} openSession={openSession}
   createdSession={r=>setDestination(r.session.title)} prepareTask={d=>setDestination(d.objective)} navigate={setDestination}/>
   {destination&&<main aria-label="已打开的工作区">{destination}</main>}</div>;
}
createRoot(document.getElementById('root')!).render(<AccountWorkspaceGate><Fixture/></AccountWorkspaceGate>);
