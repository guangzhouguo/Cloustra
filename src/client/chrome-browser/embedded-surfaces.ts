import type {DailyPreviewData,DailyStyleSheet} from '../../shared/daily-chrome-preview';
import {ChromeDocument} from '../../shared/chrome-document';

/** The nested frame loads only our same trusted renderer in an opaque sandbox.
 * Remote HTML, URLs and website scripts never become src/srcdoc. */
export function createEmbeddedSurfaces(send:(message:any)=>void){
 type State={model?:ChromeDocument;styles:DailyStyleSheet[];node?:HTMLIFrameElement;port?:MessagePort;ready:boolean;handshake?:ReturnType<typeof setTimeout>;reloads?:number;recoveredRevision?:number};
 const script=document.currentScript?.textContent??'',template='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script>'+script.replace(/<\/script/gi,'<\\/script')+'</script></body></html>';
 const frames=new Map<string,State>(),bindings=new Map<string,HTMLIFrameElement>(),pending=new Map<string,HTMLIFrameElement>(),retired=new Map<string,State>(),resources=new Map<string,DailyPreviewData[]>(),sequences=new Map<string,number>();let resourceBytes=0;
 const state=(id:string)=>{let s=frames.get(id);if(!s&&frames.size<16){s=retired.get(id)??{styles:[],ready:false};retired.delete(id);frames.set(id,s);}return s;};
 const post=(s:State,message:any)=>{if(s.ready)s.port?.postMessage(message);};
 const network=(s:State,documentId:string,events:DailyPreviewData[])=>post(s,{type:'network',documentId,events});
 let language:'en'|'zh-CN'='zh-CN';
 const seed=(id:string,s:State)=>{if(!s.model)return;post(s,{type:'ui-language',language});post(s,{type:'snapshot',value:s.model.snapshot()});network(s,id,[{kind:'inline-styles',manifest:true,styles:s.styles}]);for(const events of resources.values())network(s,id,events);for(const [childId,child]of frames)if(childId!==id&&child.model)network(s,id,[{kind:'frame',documentId:childId,snapshot:child.model.snapshot(),styles:child.styles}]);};
 const apply=(event:DailyPreviewData)=>{
  if(event.kind==='resource'){
   if(event.offset===0){const previous=resources.get(event.url);if(previous)resourceBytes-=JSON.stringify(previous).length;resources.set(event.url,[]);}
   const values=resources.get(event.url);if(values){values.push(event);resourceBytes+=JSON.stringify(event).length;while(resourceBytes>16*1024*1024){const [key,old]=resources.entries().next().value!;resourceBytes-=JSON.stringify(old).length;resources.delete(key);}}
   for(const [id,s]of frames)network(s,id,[event]);return;
  }
  if(event.kind!=='frame')return;const id=event.documentId;if(!/^[0-9a-f-]{36}$/i.test(id))return;
  // A closed/recovered child can keep the same document ID and revision.
  // Ordered preview events fence obsolete lifecycle and style history too.
  if(event.sequence!==undefined){if(!Number.isSafeInteger(event.sequence)||event.sequence<1)throw Error('Frame sequence');if(event.sequence<=(sequences.get(id)??0))return;sequences.delete(id);sequences.set(id,event.sequence);for(const key of sequences.keys()){if(sequences.size<=128)break;if(!frames.has(key)&&!retired.has(key)&&key!==id)sequences.delete(key);}}
  if(event.closed){send({type:'drafts',frameDocumentId:id,count:0});const s=frames.get(id)??retired.get(id);if(s){
   // Clear through the existing renderer. Navigating srcdoc to blank and back
   // races in WebKit and can leave an empty document with a loaded srcdoc URL.
   post(s,{type:'snapshot',value:{documentId:'closed:'+id,revision:0,title:'',url:'about:blank',projection:{localScroll:true,canonical:true},nodes:[{id:1,tag:'body',children:[]}]}});s.model=undefined;s.styles=[];if(s.node)retired.set(id,s);else s.port?.close();}frames.delete(id);
   for(const [childId,child]of frames)network(child,childId,[event]);return;}
  const s=state(id);if(!s)return;
  // A newly attached renderer is seeded at the latest revision, while retained
  // transport history can still contain older packets for this same document.
  if(event.snapshot&&s.model&&event.snapshot.documentId===id&&event.snapshot.revision<s.model.revision)return;
  if(event.styles){s.styles=event.styles;network(s,id,[{kind:'inline-styles',manifest:true,styles:s.styles}]);}
  if(event.snapshot){s.model=new ChromeDocument(event.snapshot);
   // Renderer ownership outlives closed document models, so both same-ID
   // recovery and a different frame's replacement can reuse all 16 slots.
   const node=bindings.get(id);if(!s.node&&node?.isConnected)attach(node,id);seed(id,s);}
  if(event.delta){if(!s.model)return;if(event.delta.documentId===id&&event.delta.revision<=s.model.revision)return;s.model.apply(event.delta);post(s,{type:'patch',value:event.delta});}
  if([...frames.values()].reduce((n,value)=>n+(value.model?.byteSize??0),0)>16*1024*1024)throw Error('Embedded document budget');
  for(const [childId,child]of frames)if(childId!==id)network(child,childId,[event]);
 };
 const attach=(node:HTMLIFrameElement,id:string)=>{
  for(const [otherId,otherNode]of bindings)if(otherId!==id&&otherNode===node){const other=frames.get(otherId)??retired.get(otherId);clearTimeout(other?.handshake);other?.port?.close();if(other){other.node=undefined;other.ready=false;}bindings.delete(otherId);if(otherNode===node){frames.delete(otherId);retired.delete(otherId);send({type:'drafts',frameDocumentId:otherId,count:0});}}
  if(!bindings.has(id)&&bindings.size>=16){if(pending.size<16||pending.has(id))pending.set(id,node);return;}pending.delete(id);bindings.set(id,node);
  const s=state(id);if(!s||s.node===node)return;
  clearTimeout(s.handshake);s.reloads=0;s.port?.close();s.node=node;s.ready=false;node.setAttribute('sandbox','allow-scripts');node.setAttribute('data-chrome-embedded',id);
  node.onload=()=>{if(s.node!==node||!node.isConnected)return;clearTimeout(s.handshake);s.ready=false;s.port?.close();const channel=new MessageChannel();s.port=channel.port1;channel.port1.onmessage=({data:m})=>{if(s.port!==channel.port1)return;
   if(m?.type==='ready'){clearTimeout(s.handshake);s.ready=true;if(frames.get(id)===s)seed(id,s);return;}if(frames.get(id)!==s||m?.documentId!==id)return;
   // Recover the child which asked, using its already received authoritative
   // model. Refreshing only the outer page leaves a failed child patch blank.
   if(m.type==='resync'&&s.model&&s.recoveredRevision!==s.model.revision){s.recoveredRevision=s.model.revision;seed(id,s);return;}
   if(m.type==='action')send({...m,action:{...m.action,frameDocumentId:m.action.frameDocumentId??id}});
   else if(['resync','zoom','editing','media-open'].includes(m.type))send(m);
   else if(m.type==='drafts')send({...m,frameDocumentId:id});
  };channel.port1.start();node.contentWindow?.postMessage({type:'chrome-handshake'},'*',[channel.port2]);s.handshake=setTimeout(()=>{if(s.ready||s.node!==node||!node.isConnected)return;if((s.reloads??0)>=2){if(frames.get(id)===s)send({type:'resync',documentId:id});return;}s.reloads=(s.reloads??0)+1;node.srcdoc=template;},1000);};
  node.srcdoc=template;
 };
 const forward=(message:any)=>{const id=message.frameDocumentId,s=frames.get(id);if(s)post(s,{...message,documentId:id,frameDocumentId:undefined});for(const [otherId,other]of frames)if(otherId!==id)post(other,{...message,documentId:otherId});};
 const broadcast=(message:any)=>{for(const [id,s]of frames)post(s,{...message,documentId:id});};
 const reset=()=>{for(const s of [...frames.values(),...retired.values()]){clearTimeout(s.handshake);s.port?.close();}frames.clear();retired.clear();bindings.clear();pending.clear();resources.clear();sequences.clear();resourceBytes=0;};
 const forget=(node:Node)=>{for(const [id,owner]of pending)if(owner===node)pending.delete(id);for(const [id,owner]of bindings)if(owner===node){send({type:'drafts',frameDocumentId:id,count:0});bindings.delete(id);const s=frames.get(id)??retired.get(id);if(s){clearTimeout(s.handshake);s.port?.close();s.port=undefined;s.node=undefined;s.ready=false;}retired.delete(id);}};
 const reconcile=()=>{for(const node of [...bindings.values()])if(!node.isConnected)forget(node);for(const [id,node]of [...pending]){pending.delete(id);if(node.isConnected)attach(node,id);}};
 const setLanguage=(next:'en'|'zh-CN')=>{language=next;broadcast({type:'ui-language',language});};
 return {apply,attach,forward,broadcast,reset,forget,reconcile,setLanguage};
}
