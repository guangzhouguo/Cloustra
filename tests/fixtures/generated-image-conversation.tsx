import React from 'react';
import {createRoot} from 'react-dom/client';
import {SessionConversation} from '../../src/client/SessionConversation';
import {NativeActivityStatus,resolveNativeActivity} from '../../src/client/NativeActivityStatus';
import {setToken} from '../../src/client/api';
import type {SessionItem} from '../../src/shared/types';
import '../../src/client/styles.css';
setToken('fixture-token');
const generated:SessionItem={id:'generated',turnId:'turn',role:'tool',kind:'imageGeneration',text:'图片生成 · completed',timestamp:null,activityStatus:'completed',turnStatus:'completed',images:[{id:'generated',name:'generated.png',url:'/api/session-images/generated-fixture'}]};
const params=new URLSearchParams(location.search);
const single=params.has('single');
const body:SessionItem[]=[
 {id:'inline',turnId:'a',role:'assistant',kind:'agentMessage',timestamp:null,
  text:'![Square](/art/square.png)',images:[{id:'square',sourceUrl:'/art/square.png',name:'square.png',url:'/api/session-images/generated-fixture'}]},
 {id:'attached',turnId:'b',role:'assistant',kind:'agentMessage',timestamp:null,
  text:'Portrait',images:[{id:'portrait',name:'portrait.png',url:'/api/session-images/portrait'}]},
];
const items:SessionItem[]=[
 {id:'user',turnId:'turn',role:'user',kind:'userMessage',text:'请生成图片',timestamp:null},
 {id:'activity',turnId:'turn',role:'tool',kind:'activityGroup',text:'处理过程',timestamp:null,activityItems:single?[generated]:[generated,
   {...generated,id:'second',images:[{id:'second',name:'second.png',url:'/api/session-images/generated-second'}]}]},
 {id:'final',turnId:'turn',role:'assistant',kind:'agentMessage',text:'图片已完成',timestamp:null,assistantPhase:'final'},
];
const running: SessionItem[] = [
 {id:'progress', turnId:'next', role:'assistant', kind:'agentMessage', text:'正在检查图片', timestamp:null, assistantPhase:'commentary', turnStatus:'inProgress'},
 {id:'command', turnId:'next', role:'tool', kind:'commandExecution', text:'检查', timestamp:null, activityStatus:'inProgress', turnStatus:'inProgress'},
];
function Fixture(){
 const [finished,finish]=React.useState(false);
 if(params.has('body'))return <SessionConversation application="codex" items={body}/>;
 return <>
 <button onClick={()=>finish(true)}>完成生成</button>
 <SessionConversation application="codex" items={finished?[...items,...running]:items.slice(0,-1)}/>
 <NativeActivityStatus activity={resolveNativeActivity({threadId:'fixture',online:true,state:{threadId:'fixture',turnId:'next',phase:'working',observedAt:'2026-01-01T00:00:00Z'}})}/>
</>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
