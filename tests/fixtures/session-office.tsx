import {WorkbenchRecentDocuments} from '../../src/client/WorkbenchRecentDocuments';
import {installMobileViewport} from '../../src/client/mobile';
import '../../src/client/direct-connection.css';
import {useState} from 'react';
import {WorkbenchLayout} from './WorkbenchLayout';
import {leaveWorkbenchDocument} from '../../src/client/workbench-actions';
import {createRoot} from 'react-dom/client';
import {FixtureToolWindows} from './tool-window-provider';
import {UwDocumentHost} from '../../src/client/UwDocumentEditor';
import {openUwDocument} from '../../src/client/uw-document-client';
import {rememberDocument} from '../../src/client/document-reads';
import {computerBasePath} from '../../src/client/computer-scope';
import {useToolWindows} from '../../src/client/ToolWindows';
import type {DocumentView} from '../../src/client/tool-window-state';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
import '../../src/client/mobile-navigation.css';
const params=new URLSearchParams(location.search),thread=params.get('thread')!,id=params.get('id')!,second=params.get('second');
if(params.has('phoneShell'))installMobileViewport();
setToken('synthetic-word-test');
// Reproduce a pre-fix generic descriptor restored from the local preview cache.
if(!params.has('freshDocument'))rememberDocument({id,threadId:thread,name:'报名表.docx',kind:'file',revision:0,pageCount:0,sourcePath:'',downloadUrl:`/api/uw/codex/sessions/${thread}/documents/${id}/download?revision=0`});
function ViewCommands(){
 const store=useToolWindows();
 const open=(view:DocumentView)=>store.open({kind:'document',source:{documentId:id},view,owner:{computerBase:computerBasePath(),threadId:thread,sessionTitle:'Word 回归'}});
 return <><button onClick={()=>open('pages')}>用分页批注打开</button><button onClick={()=>open('office')}>用正文编辑打开</button></>;
}
function UnifiedFixture(){
 const [view,setView]=useState('应用'),[task,setTask]=useState('');
 const phone=params.has('phoneShell');
 return <section className="workspace-shell" style={phone?undefined:{display:'flex',flexDirection:'column'}}>
  <div className={phone?'mobile-application-rail':undefined}><nav className={phone?'mobile-application-switcher':undefined} aria-label="四个工作台入口">{['应用','文件','项目','任务'].map(name=><button key={name} onClick={()=>{leaveWorkbenchDocument();setView(name);}}>{name}入口</button>)}</nav></div>
  <div className="workspace-body" style={{flex:1}}>{phone&&<section className="direct-connection" data-connected="true"><span role="status">使用云端</span></section>}<WorkbenchLayout ready hostName="Fixture host" onPrepareTask={draft=>{leaveWorkbenchDocument();setView('任务');setTask(draft.objective);}}>
   <section aria-label={view+'入口内容'}><p>{view}</p><button onClick={()=>openUwDocument(thread,{documentId:id})}>打开 Word</button>{second&&<button onClick={()=>openUwDocument(thread,{documentId:second})}>打开第二份 Word</button>}<ViewCommands/>{(view==='应用'||view==='文件')&&<WorkbenchRecentDocuments ready/>}{task&&<p role="status">任务草稿：{task}</p>}</section>
  </WorkbenchLayout></div>
 </section>;
}
createRoot(document.getElementById('root')!).render(<FixtureToolWindows>{params.has('workbench')?<UnifiedFixture/>:<section className="workspace-shell" style={{display:'block'}}><button onClick={()=>openUwDocument(thread,{documentId:id})}>打开 Word</button>{second&&<button onClick={()=>openUwDocument(thread,{documentId:second})}>打开第二份 Word</button>}<ViewCommands/></section>}<UwDocumentHost threadId={thread} sessionTitle="Word 回归"/></FixtureToolWindows>);
