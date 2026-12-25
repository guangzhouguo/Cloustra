import React,{useState,useEffect,useSyncExternalStore} from 'react';
import {createRoot} from 'react-dom/client';
import {createToolWindowStore,type ToolWindowEntry} from '../../src/client/tool-window-state';
import {useUpdateWorkspace} from '../../src/client/update-workspace';
import {useUpdateDocument,useUpdateDraft} from '../../src/client/update-documents';
import {useLocalDocumentDraft} from '../../src/client/use-local-document-draft';
import {workspaceSessionDrafts} from '../../src/client/workspace-session-drafts';
import {useSessionText} from '../../src/client/workspace-session-drafts';
import type {UwDocument} from '../../src/shared/uw-documents';

const store=createToolWindowStore(),drafts=workspaceSessionDrafts();
const owner={threadId:'fixture',computerBase:'',sessionTitle:'Fixture'};
const doc={id:'file',threadId:owner.threadId,revision:1,kind:'file',name:'test.txt',textKind:'txt'} as UwDocument;

function Document({entry}:{entry:ToolWindowEntry}){
 const [text,setText]=useState(''),local=useLocalDocumentDraft(doc);
 useEffect(()=>{store.setDocumentTab(entry.id,doc.name,!!text);},[entry.id,text]);
 useUpdateDocument(entry.id,()=>({id:doc.id,threadId:doc.threadId,revision:doc.revision,dirty:!!text,view:'pages'}));
 const edit=(value:string)=>{setText(value);local.schedule(()=>({kind:'text',text:value}));};
 useUpdateDraft(doc,local,true,!!text,mode=>{
  if(local.recovery?.payload.kind==='text'){setText(local.recovery.payload.text);local.adopt(mode);}
 });
 return <div className="text-file-content"><textarea aria-label="Document" value={text} onChange={e=>edit(e.target.value)}/><span>{local.status}</span></div>;
}
function Fixture(){
 const entries=useSyncExternalStore(store.subscribe,store.getSnapshot),text=useSessionText(drafts,owner.threadId);
 useUpdateWorkspace(store,true);
 return <>
  <textarea aria-label="Message" data-update-session={owner.threadId} value={text} onChange={e=>drafts.editText(owner.threadId,e.target.value)}/>
  <button onClick={()=>store.open({kind:'document',owner,source:{documentId:doc.id},sessionTab:true})}>Open</button>
  {entries.map(entry=><Document key={entry.id} entry={entry}/>)}
 </>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
