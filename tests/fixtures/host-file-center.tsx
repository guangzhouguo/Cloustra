import React,{useRef,useState} from 'react';
import {ComposerTools} from '../../src/client/ComposerTools';
import {CodexDrafts} from '../../src/client/codex-sync';
import {FileCenterButton} from '../../src/client/FileCenterButton';
import {CodexDraftFiles} from '../../src/client/CodexDraftFiles';
import {CodexDraftImages} from '../../src/client/CodexDraftImages';
import {createRoot} from 'react-dom/client';
import {FixtureToolWindows} from './tool-window-provider';
import {MagicSpace} from '../../src/client/MagicSpace';
import {HostFileCenter} from '../../src/client/HostFileCenter';
import {setToken} from '../../src/client/api';
import {applyViewLanguage} from '../../src/client/language';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
setToken('fixture-token');
function Composer(){
 const local=useRef<HTMLInputElement>(null);
 const threadId='435d5000-fb76-4e01-aaaa-26416c3e0980',drafts=useRef(new CodexDrafts()).current;
 const [,render]=useState(0),changed=()=>render(n=>n+1),draft=drafts.get(threadId);
 return <form className="composer session-composer codex-composer" onSubmit={event=>{event.preventDefault();throw Error('unexpected send');}}>
  <CodexDraftFiles files={draft.files} onRemove={id=>{drafts.removeFile(threadId,id);changed();}}/>
  <CodexDraftImages images={draft.images} threadId={threadId} onRemove={id=>{drafts.removeImage(threadId,id);changed();}}/>
  <textarea aria-label="消息"/>
  <input hidden type="file" multiple ref={local}/>
  <div className="session-compose-toolbar"><ComposerTools><FileCenterButton pickLocal={()=>local.current?.click()} disabled={false} changed={changed} title="杭州行程规划" threadId={threadId} drafts={drafts}/></ComposerTools></div>
 </form>;
}
const session=new URLSearchParams(location.search).get('mspace');
const english=new URLSearchParams(location.search).get('language')==='en';
if(english)await applyViewLanguage('en');
const center=session?<MagicSpace threadId={session} sessionTitle={english?'Hangzhou itinerary':'杭州行程规划'} active ready open onOpenChange={()=>{}} onSelectSession={()=>{}}/>:new URLSearchParams(location.search).has('composer')?<Composer/>:<HostFileCenter ready onHome={()=>{}} onDraft={()=>{}}/>;
createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).has('windows')?<FixtureToolWindows>{center}</FixtureToolWindows>:center);
