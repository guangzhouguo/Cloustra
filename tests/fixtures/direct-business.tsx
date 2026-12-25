import {useService} from '../../src/client/hooks';
import {FixtureToolWindows} from './tool-window-provider';
import {butlerChatEndpoint} from '../../src/client/application-routing';
import type {Bootstrap,ChatMessage,TaskRecord} from '../../src/shared/types';
import {FilePreviewCard} from '../../src/client/FilePreviewCard';
import {Message} from '../../src/client/components';
import {SyncedImages} from '../../src/client/SyncedImages';
import {createRoot} from 'react-dom/client';
import {useEffect,useState} from 'react';
import {MobileAccessGate} from '../../src/client/MobileAccess';
import {DirectConnection,useDirectConnection} from '../../src/client/DirectConnection';
import * as api from '../../src/client/api';
import {FilePreviewHost} from '../../src/client/FilePreview';
import {UwDocumentHost} from '../../src/client/UwDocumentEditor';
import {MagicSpace} from '../../src/client/MagicSpace';
import {openFilePreview} from '../../src/client/file-preview-client';
import {CodexDraftFiles} from '../../src/client/CodexDraftFiles';
import {CodexDraftImages} from '../../src/client/CodexDraftImages';
import {PaintHostProject} from '../../src/client/PaintHostProject';
import {BrowserJobView} from '../../src/client/BrowserWorkspace';
import {RemoteDownload} from '../../src/client/RemoteDownload';
import {CachedImage} from '../../src/client/CachedImage';
import {MessageContent} from '../../src/client/message-content';
import {UwDocumentScope} from '../../src/client/uw-document-client';
import {PaintWorkspace} from '../../src/client/PaintWorkspace';
import type {BrowserJob} from '../../src/shared/browser';
import type {PaintLibraryEntry} from '../../src/shared/paint';
const config=(window as any).businessConfig;
function ServiceProbe(){const service=useService();return <output id="service-probe">{service.loading?'loading':service.error?'error':'ready'}</output>;}
function Harness(){
 const [magicOpen,setMagicOpen]=useState(false);
 const direct=useDirectConnection(),[error,setError]=useState(''),[attachment,setAttachment]=useState<any>(),[sentMessage,setSentMessage]=useState<ChatMessage>(),[drafts,setDrafts]=useState<any[]>([]),[entry,setEntry]=useState<PaintLibraryEntry>(),[layered,setLayered]=useState(''),[job,setJob]=useState<BrowserJob>(),[image,setImage]=useState(''),[imageAttachment,setImageAttachment]=useState<any>(),[mounted,setMounted]=useState(true),[paintWorkspace,setPaintWorkspace]=useState(false),[paintSource,setPaintSource]=useState<any>(null),[synced,setSynced]=useState<any[]>([]),[sharedImage,setSharedImage]=useState(''),[firstShared,setFirstShared]=useState(true);
 useEffect(()=>api.setToken(config.csrfToken),[]);
 const run=(action:()=>Promise<void>)=>void action().catch(e=>setError(api.errorText(e)+' '+api.getDirectController().snapshot.reason));
 const refreshJob=async()=>{if(job)setJob(await api.apiGet(`/api/browser/jobs/${job.id}`));};
 (window as any).business={...api,setAttachment,setImage,setImageAttachment,setMounted,setSynced,setPaintSource,setSharedImage,setFirstShared,setJob,setEntry,refreshJob,jobId:job?.id};
 return <>{config.serviceTracking&&<ServiceProbe/>}<DirectConnection/><p id="direct-state">{direct.state}</p><p role="alert" id="fixture-error">{error}</p><textarea aria-label="Retained draft" defaultValue="保留草稿"/>
  <input type="file" aria-label="Upload attachment" onChange={e=>{const file=e.target.files?.[0];if(file)run(async()=>setAttachment(await api.uploadAttachment(file)));}}/>
  {attachment&&<><button onClick={()=>run(async()=>{
   const task=await api.apiPost<TaskRecord>(butlerChatEndpoint('butler'),{requestId:crypto.randomUUID(),text:'Synthetic attachment',model:'deepseek-v4-flash',attachmentIds:[attachment.id]});
   const data=await api.apiGet<Bootstrap>('/api/bootstrap'),message=data.messages.find(item=>item.role==='user'&&item.taskId===task.id);
   if(!message)throw Error('Sent attachment message missing');setSentMessage(message);
  })}>Send attachment</button>{sentMessage&&(sentMessage.attachments?.[0]?.id===attachment.id?<section id="sent-message" data-message-id={sentMessage.id}><Message message={sentMessage}/></section>:<Message message={{id:'fixture-file-action',taskId:null,role:'user',text:'Synthetic file action',createdAt:'2026-10-18',attachments:[attachment]}}/>)}<p id="attachment">{JSON.stringify(attachment)}</p><RemoteDownload path={attachment.url} download={attachment.name}>下载附件</RemoteDownload><button onClick={()=>openFilePreview(config.thread,{url:attachment.url})}>预览 TXT 附件</button></>}
  <input type="file" aria-label="Upload Codex document" onChange={e=>{const file=e.target.files?.[0];if(file)run(async()=>{const document=await api.uploadUwDocument(config.thread,file);setDrafts([{id:document.id,name:file.name,state:'ready',document}]);});}}/>
  <CodexDraftFiles files={drafts} onRemove={()=>setDrafts([])}/>
  {mounted&&image&&<><section id="image-attachment">{imageAttachment&&<Message message={{id:'fixture-image',role:'user',text:'Synthetic image',createdAt:'2026-10-18',attachments:[imageAttachment]} as any}/>}</section><CachedImage src={image} alt="Scoped image"/><CodexDraftImages images={[{id:'fixture',name:'Scoped draft',state:'ready',previewUrl:'blob:unused',attachment:{url:image}} as any]} onRemove={()=>{}}/></>}
  {sharedImage&&<section id="shared-images">{firstShared&&<CachedImage src={sharedImage} alt="First shared"/>}<CachedImage src={sharedImage} alt="Second shared"/></section>}
  <button onClick={()=>openFilePreview(config.thread,{path:config.officePath})}>预览 Office 文件</button><button onClick={()=>openFilePreview(config.thread,{path:config.imagePath})}>预览可编辑图片</button>
  {direct.state==='ready'&&<FilePreviewCard item={config.pdfItem}/>}<section id="synced-images"><SyncedImages images={synced}/></section>
  <FilePreviewHost threadId={config.thread} sessionTitle="Synthetic"/><UwDocumentHost threadId={config.thread} sessionTitle="Synthetic"/><MagicSpace open={magicOpen} onOpenChange={setMagicOpen} threadId={config.thread} sessionTitle="Synthetic" active ready={direct.state==='ready'} onSelectSession={()=>{}}/>
  <UwDocumentScope value={config.thread}><MessageContent text={'[远端文件](http://127.0.0.1/synthetic.txt) [普通网站](https://example.test/) '}/></UwDocumentScope>
  <button onClick={()=>run(async()=>{setEntry(await api.apiPost('/api/paint/library/open',{path:config.paintPath}));})}>打开绘画源</button>
  {entry&&<><p id="paint-entry">{JSON.stringify(entry)}</p><RemoteDownload path={entry.downloadUrl+'?revision='+entry.revision} download={entry.name}>下载绘画源</RemoteDownload><input type="file" aria-label="Save paint" onChange={e=>{const file=e.target.files?.[0];if(file)run(async()=>{const result=await api.savePaintCanvasSource(file,undefined,undefined,{paintId:entry.id,revision:entry.revision});setEntry(result.entry);});}}/><input type="file" aria-label="Compose paint region" onChange={e=>{const file=e.target.files?.[0];if(file)run(async()=>{const region=await api.apiPost<any>('/api/paint/regions',{source:entry.source,revision:entry.revision,rect:{x:1,y:2,width:3,height:3},syncOriginal:true});const result=await api.composePaintRegion(region.id,file,undefined,entry.revision);setEntry(result.entry);});}}/></>}
  <button onClick={()=>run(async()=>{const entry=await api.apiPost<PaintLibraryEntry>('/api/paint/library/open',{path:config.layeredPath,layered:true});setLayered(entry.id);})}>打开分层工程</button>
  {layered&&<PaintHostProject id={layered} beforeExport={async()=>{}} onClose={()=>setLayered('')}/>}
  <button onClick={()=>run(async()=>setJob(await api.apiPost('/api/browser/jobs',{requestId:crypto.randomUUID(),text:'Synthetic download',model:'deepseek-v4-flash'})))}>启动网页任务</button>
  {job&&<BrowserJobView job={job} online fresh busy={false} lockedCardIds={[]} onStop={()=>{}} onRefresh={()=>void refreshJob()} onRespond={body=>run(async()=>setJob(await api.apiPost(`/api/browser/jobs/${job.id}/respond`,{...body,requestId:crypto.randomUUID()})))} onJobUpdated={setJob}/>}
  <button onClick={()=>setPaintWorkspace(v=>!v)}>真实绘画引擎</button>{paintWorkspace&&<PaintWorkspace active source={paintSource}/>}
 </>;
}
createRoot(document.getElementById('root')!).render(<FixtureToolWindows>{<MobileAccessGate><Harness/></MobileAccessGate>}</FixtureToolWindows>);
