import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {SessionConversation} from '../../src/client/SessionConversation';
import {useConversationScroll} from '../../src/client/useConversationScroll';
import type {SessionItem} from '../../src/shared/types';
import '../../src/client/styles.css';
const tool=(id:string):SessionItem=>({id,turnId:'turn',role:'tool',kind:'commandExecution',activityLabel:id,text:id,timestamp:null,turnStatus:'inProgress'});
const mode=new URLSearchParams(location.search).get('mode');
const later=Array.from({length:30},(_,index)=>tool(`later-${index+1}`));
const earlier:SessionItem[]=mode==='steering'?[tool('earlier'),{...tool('steer'),role:'user',kind:'userMessage',text:'Steering request'}]:Array.from({length:30},(_,index)=>tool(`earlier-${index+1}`));
function Fixture(){
  const [items,setItems]=useState(later);const scroll=useConversationScroll('fixture',true);
  // Exercise our own restoration, including browsers without native anchoring.
  return <><style>{'.activity-records { overflow-anchor: none; }'}</style><button onClick={()=>{scroll.preparePrepend();setItems(previous=>[...earlier,...previous]);}}>Load earlier</button><div ref={scroll.viewportRef} data-viewport style={{height:300,overflow:'auto',overflowAnchor:'none',width:600}}><div ref={scroll.contentRef}>
    <SessionConversation application="codex" items={items}/><div style={{height:800}}>Following content</div>
  </div></div></>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
