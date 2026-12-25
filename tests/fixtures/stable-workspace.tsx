import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserWorkspace} from '../../src/client/AndroidWorkspaceNavigation';
import {AccountDeviceDialog} from '../../src/client/AccountDevices';
import {WorkspaceAbout} from '../../src/client/WorkspaceAbout';
import {applyViewLanguage} from '../../src/client/language';
import {readWorkspaceDirectory} from '../../src/client/app-workspace-client';
import {RoomConversations} from '../../src/client/town/RoomConversations';
import '../../src/client/styles.css';

const id='11111111-1111-4111-8111-111111111111';
const host={id,name:'Air',url:location.origin+'/computers/'+id+'/',developmentUrl:'https://hub.example:8445/',platform:'darwin',online:true};
const account={account:{id,username:'test',brainId:id},hostId:id,hosts:[host],session:{id,deviceName:'Air',expiresAt:Date.now()+1000,createdAt:Date.now()},csrfToken:'test'};
const project={id,name:'Project',roots:[],nativeProjectId:null};
const ordinary={id:'22222222-2222-4222-8222-222222222222',projectId:id,agent:'codex',title:'Regular chat',updatedAt:'now',cwd:'',archived:false,nativeThreadId:null,collaboration:'no_execute'};
const main={...ordinary,id:'33333333-3333-4333-8333-333333333333',agent:'deepseek',title:'Legacy main'};
// Keep desktop requests pending until the test responds. No OS actions are performed.
function desktopAction(action:string){
 const log=document.body.dataset;
 log.actions=[log.actions,navigator.userActivation.isActive?action:'automatic'].filter(Boolean).join(',');
 return new Promise<boolean>((resolve,reject)=>window.addEventListener('finish-about-action',event=>{
  const result=(event as CustomEvent<boolean|'reject'>).detail;
  if(result==='reject')reject(new Error('Fixture failure'));
  else resolve(result);
 },{once:true}));
}
window.cloustraAbout={
 info:async()=>({version:'1.2.3',channel:'stable',canCheck:true,canOpenFullDiskAccess:true,canQuitAndStop:true}),
 check:()=>desktopAction('check'),
 openFullDiskAccess:()=>desktopAction('openFullDiskAccess'),
 quitAndStop:()=>desktopAction('quitAndStop'),
};
const directory=await readWorkspaceDirectory(async()=>({projects:[project],sessions:[ordinary,main],capabilities:{roomCoordinator:true},observedAt:'now',sync:{available:true,note:''}}));
await applyViewLanguage(location.search==='?en'?'en':'zh-CN');
function Fixture(){
 const [open,setOpen]=useState(false);
 const noop=()=>{};
 return <BrowserWorkspace.Provider value={true}>
  <WorkspaceAbout/>
  <button onClick={()=>setOpen(true)}>Devices</button>
  {open&&<AccountDeviceDialog state={account} onClose={()=>setOpen(false)}/>}
  <RoomConversations project={project} directory={directory} active ready requestedSession={main.id}
    onCreate={noop} onBack={noop} onTown={noop} onDesk={noop} onSession={noop} onProjects={noop}/>
 </BrowserWorkspace.Provider>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
