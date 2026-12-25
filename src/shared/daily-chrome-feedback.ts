import type {ChromeAction} from './chrome-browser.js';
import type {DailyChromeCommand} from './daily-chrome.js';
interface DailyFeedbackSource {point?:(point:{x:number;y:number})=>Promise<{x:number;y:number}>;nativeDocumentId?:string;evaluate<T>(expression:string):Promise<T>;command(command:DailyChromeCommand):Promise<unknown>}
const browserError=(message:string,status=400)=>Object.assign(Error(message),{status});

// A virtual list must recycle rows on the source page. Check the live document
// and geometry in the same evaluation as the write, without reading row content.
function scrollMailList(top:number){
 return String.raw`
  const url=new URL(location.href);
  if(c.active===false||window!==window.top||url.protocol!=='https:'||url.port||url.username||url.password||
     !['mail.qq.com','wx.mail.qq.com','w.mail.qq.com'].includes(url.hostname)||
     /(?:^|[\/#])(?:login\w*|logout|compose|readmail|attachment|download|view_?file)(?:[\/?#.]|$)/i.test(url.pathname+url.hash))
   throw Error('not a mailbox');
  if(!(n instanceof HTMLElement)||n.ownerDocument!==document||n.getRootNode()!==document||
     !['MAIN','SECTION','DIV','UL'].includes(n.tagName)||n===document.scrollingElement||n.isContentEditable||
     n.closest('form,input,textarea,select,button,a,label,nav,aside,[role="navigation"],[role="button"],[role="link"],[hidden],[aria-hidden="true"],[aria-disabled="true"]'))
   throw Error('not a list pane');
  const protectedArea='dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"],[popover],.popup,.modal,'+
   'input[type="password"],#login_div,#qrlogin,#login_frame,iframe[name="login_frame"],'+
   'textarea,[role="textbox"],[contenteditable]:not([contenteditable="false"]),.editable,.mail-compose,.compose-editor,.editor-content,'+
   'article,[role="article"],[data-mail-body],#mailContentContainer,#qqmail_mail_container,#mailContent,#readmail_content,#readmail_table,'+
   '#attachlist,#sendarea,.readmail,.mail-detail,.mail-read,.mail-reader,.mail-body,.mail-content-body,.mail-read-body';
  if(n.closest(protectedArea)||n.querySelector('form')||
     Array.from(document.querySelectorAll(protectedArea)).some(p=>p.getClientRects().length&&getComputedStyle(p).visibility==='visible'))
   throw Error('protected area');
  let list=false;
  for(let p=n;p&&p!==document.body;p=p.parentElement){
   const names=(p.id+' '+p.className).replace(/([a-z0-9])([A-Z])/g,'$1-$2').replace(/[-_]+/g,'-').toLowerCase();
   if(/(?:^|[\s-])(?:sidebar|folder-list|folder-tree|login|qrlogin|compose|editor|popup|modal|readmail|attachment-list|attachment-item|mail-(?:body|read|reader|detail|view|attachments?|content-body|content-container))(?:[\s-]|$)/.test(names))
    throw Error('protected pane');
   if(['list','formlist','mailList'].includes(p.id)||/(?:^|[\s-])(?:(?:mail|email|message)-?(?:list|table|items)|virtual-(?:list|scroll|scroller)|recycle-scroller)(?:-container|-body|-wrapper|-wrap|-view|-panel|-content)?(?:\s|$)/.test(names))list=true;
  }
  if(!list&&!n.querySelector('[data-mail-id],[data-mailid],.mail-list-item,.mail-item,.mailListItem,.qm-mail-list-item'))throw Error('not a mail list');
  const style=getComputedStyle(n),max=n.scrollHeight-n.clientHeight;
  if(!['auto','scroll','overlay'].includes(style.overflowY)||style.visibility!=='visible'||style.opacity==='0'||
     style.pointerEvents==='none'||n.clientHeight<60||!n.clientWidth||max<=0)throw Error('not scrollable');
  n.scrollTop=Math.min(${JSON.stringify(top)},max);
 `;
}
/** Typed feedback; only this trusted desktop code constructs CDP expressions. */
export class DailyFeedbackExecutor {
 constructor(private source:DailyFeedbackSource){}
 async apply(action:ChromeAction,leaseId:string,seq:number,guard:()=>void,requestId?:string){
  if(action.frameDocumentId&&action.frameDocumentId!==this.source.nativeDocumentId)throw browserError('此后台暂不支持嵌入页面交互。',422);
  if(action.kind==='viewport'||action.kind==='scroll'&&action.mailList!==true)return;
  if(!('nodeId'in action)||!this.source.nativeDocumentId)throw browserError('网页交互尚未准备好。',409);
  const id=this.source.nativeDocumentId,scope=`const c=window.__butlerChromeCollector;if(!c||c.documentId!==${JSON.stringify(id)})throw Error('document changed');const n=c.node(${action.nodeId});if(!n||!n.isConnected||n.closest?.(':disabled,[inert]'))throw Error('node changed');`;
  // Consult the live renderer as well as event-driven ownership immediately
  // before native child input. Navigation notifications can arrive later.
  const native=async(command:DailyChromeCommand)=>{if(action.frameDocumentId){await this.source.evaluate(`(()=>{${scope}})()`);guard();}return this.source.command(command);};
  guard();
  if(requestId&&['drag','click','key','submit'].includes(action.kind))await this.source.evaluate(`(()=>{${scope}window.__butlerDailyPopups?.arm(${JSON.stringify(requestId)},${action.nodeId});})()`);
  if(action.kind==='scroll'){
   if(action.frameDocumentId!==undefined||!Number.isSafeInteger(action.nodeId)||action.nodeId<=0||
      action.left!==0||!Number.isFinite(action.top)||action.top<0||action.top>10000000)throw browserError('无效的邮件列表滚动。');
   await this.source.evaluate(`(()=>{${scope}${scrollMailList(action.top)}})()`);
  }else if(action.kind==='drag'){
   const geometry=await this.source.evaluate<{x:number;y:number;width:number;height:number;touch:boolean}>(`(()=>{${scope}n.scrollIntoView({behavior:'instant',block:'center',inline:'nearest'});const r=n.getBoundingClientRect(),s=getComputedStyle(n);if(!r.width||!r.height||s.visibility!=='visible'||s.pointerEvents==='none')throw Error('not draggable');const x=r.x+${JSON.stringify(action.points[0].x)}*r.width,y=r.y+${JSON.stringify(action.points[0].y)}*r.height;let hit=document.elementFromPoint(x,y);const roots=[];for(let owner=n.getRootNode();owner instanceof ShadowRoot;owner=owner.host.getRootNode())roots.unshift(owner);for(const root of roots){if(hit!==root.host)break;hit=root.elementFromPoint(x,y);}let owned=false;for(let candidate=hit;candidate;candidate=candidate.getRootNode() instanceof ShadowRoot?candidate.getRootNode().host:null){if(candidate===n||n.contains(candidate)){owned=true;break;}}if(!owned)throw Error('drag target covered');return {x:r.x,y:r.y,width:r.width,height:r.height,touch:c.interaction?.(n)==='touch-drag'};})()`);
   const positions=await Promise.all(action.points.map(async p=>{const point={x:geometry.x+p.x*geometry.width,y:geometry.y+p.y*geometry.height};return {...(this.source.point?await this.source.point(point):point),t:p.t};}));
   const first=positions[0];let down=false;
   if(geometry.touch){try{for(let index=0;index<positions.length;index++){guard();const p=positions[index];await native({kind:'protocol',method:'Input.dispatchTouchEvent',params:{type:index?'touchMove':'touchStart',touchPoints:[{id:1,x:p.x,y:p.y,radiusX:1,radiusY:1,force:1}]}});down=true;}guard();await native({kind:'protocol',method:'Input.dispatchTouchEvent',params:{type:'touchEnd',touchPoints:[]}});down=false;}finally{if(down)await this.source.command({kind:'protocol',method:'Input.dispatchTouchEvent',params:{type:'touchCancel',touchPoints:[]}}).catch(()=>{});}}
   else {
   try{guard();await native({kind:'protocol',method:'Input.dispatchMouseEvent',params:{type:'mouseMoved',x:first.x,y:first.y,buttons:0}});guard();await native({kind:'protocol',method:'Input.dispatchMouseEvent',params:{type:'mousePressed',x:first.x,y:first.y,button:'left',buttons:1,clickCount:1}});down=true;
    for(const p of positions.slice(1)){guard();await native({kind:'protocol',method:'Input.dispatchMouseEvent',params:{type:'mouseMoved',x:p.x,y:p.y,button:'left',buttons:1}});}
    guard();const last=positions.at(-1)!;await native({kind:'protocol',method:'Input.dispatchMouseEvent',params:{type:'mouseReleased',x:last.x,y:last.y,button:'left',buttons:0,clickCount:1}});down=false;
   }finally{if(down)await this.source.command({kind:'protocol',method:'Input.dispatchMouseEvent',params:{type:'mouseReleased',x:-1,y:-1,button:'left',buttons:0,clickCount:0}}).catch(()=>{});}
   }
  }else if(action.kind==='click'||action.kind==='toggle'){
   const point=await this.source.evaluate<{x:number;y:number}|null>(`(()=>{${scope}${action.kind==='toggle'?`if(!(n instanceof HTMLInputElement))throw Error('control');if(n.checked===${JSON.stringify(action.checked)})return null;`:''}n.scrollIntoView({behavior:'instant',block:'center',inline:'nearest'});const s=getComputedStyle(n);if(s.visibility!=='visible'||s.pointerEvents==='none')throw Error('not clickable');for(const r of n.getClientRects()){const left=Math.max(0,r.left),right=Math.min(innerWidth,r.right),top=Math.max(0,r.top),bottom=Math.min(innerHeight,r.bottom);if(right<=left||bottom<=top)continue;const x=(left+right)/2,y=(top+bottom)/2;let hit=document.elementFromPoint(x,y);const roots=[];for(let owner=n.getRootNode();owner instanceof ShadowRoot;owner=owner.host.getRootNode())roots.unshift(owner);for(const root of roots){if(hit!==root.host)break;hit=root.elementFromPoint(x,y);}for(let candidate=hit;candidate;candidate=candidate.getRootNode() instanceof ShadowRoot?candidate.getRootNode().host:null){if(candidate===n||n.contains(candidate))return {x,y};}}throw Error('not clickable');})()`);
   guard();if(point){if(this.source.point)Object.assign(point,await this.source.point(point));let down=false;try{for(const type of ['mousePressed','mouseReleased']){guard();await native({kind:'protocol',method:'Input.dispatchMouseEvent',params:{type,x:point.x,y:point.y,button:'left',clickCount:1}});down=type==='mousePressed';guard();}}finally{if(down)await this.source.command({kind:'protocol',method:'Input.dispatchMouseEvent',params:{type:'mouseReleased',x:-1,y:-1,button:'left',buttons:0,clickCount:0}}).catch(()=>{});}}
  }else if(action.kind==='key'){
   await this.source.evaluate(`(()=>{${scope}n.focus({preventScroll:true});})()`);guard();const key=action.key==='Space'?' ':action.key.replace('Shift+',''),code=key==='Enter'?13:key==='Tab'?9:key==='Backspace'?8:key==='Delete'?46:key==='Escape'?27:key===' '?32:{ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40}[key]??0;
   let down=false;try{guard();await native({kind:'protocol',method:'Input.dispatchKeyEvent',params:{type:'keyDown',key,code:key===' '?'Space':key,windowsVirtualKeyCode:code,nativeVirtualKeyCode:code,modifiers:action.key.startsWith('Shift+')?8:0,...(key==='Enter'?{text:'\r',unmodifiedText:'\r'}:{})}});down=true;guard();await native({kind:'protocol',method:'Input.dispatchKeyEvent',params:{type:'keyUp',key,windowsVirtualKeyCode:code}});down=false;guard();}finally{if(down)await this.source.command({kind:'protocol',method:'Input.dispatchKeyEvent',params:{type:'keyUp',key,windowsVirtualKeyCode:code}}).catch(()=>{});}
  }else{
   const operation=action.kind==='submit'?`if(!(n instanceof HTMLFormElement))throw Error('form');n.requestSubmit();`:action.kind==='select'?`if(!(n instanceof HTMLSelectElement)||![...n.options].some(o=>o.value===${JSON.stringify(action.value)}&&!o.disabled))throw Error('option');n.value=${JSON.stringify(action.value)};n.dispatchEvent(new Event('input',{bubbles:true,composed:true}));n.dispatchEvent(new Event('change',{bubbles:true}));`:`if(!(n instanceof HTMLInputElement||n instanceof HTMLTextAreaElement)||['file','hidden','submit','reset','button','checkbox','radio'].includes(n.type))throw Error('control');Object.getOwnPropertyDescriptor(n instanceof HTMLInputElement?HTMLInputElement.prototype:HTMLTextAreaElement.prototype,'value').set.call(n,${JSON.stringify('value'in action?action.value:'')});n.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,inputType:'insertText'}));`;
   await this.source.evaluate(`(()=>{${scope}${operation}})()`);
  }
  // Collection confirmation is independent of native dispatch. No load/idle wait.
  void this.source.evaluate(`(()=>{const c=window.__butlerChromeCollector;if(c?.documentId===${JSON.stringify(id)})void c.mark(${JSON.stringify(leaseId)},${seq});})()`).catch(()=>{});
 }
}
