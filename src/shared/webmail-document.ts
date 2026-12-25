import {webmailKey} from './webmail-identity.js';
import {CHROME_LIMITS,type ChromeNode,type ChromeSnapshot} from './chrome-browser.js';
import type {WebmailBody,WebmailProvider,WebmailRow} from './webmail.js';

export interface WebmailDocument {
 state:'list'|'login'|'message'|'unknown';
 address?:string;folder?:string;rows:WebmailRow[];message?:WebmailBody;
 hasMore?:boolean;total?:number;scroll?:{nodeId:number;top:number;max:number;step:number};
 next?:boolean;previous?:boolean;targets:Map<string,number>;
 confirmedRead?:Set<string>;
 subjectIds?:Map<string,number>;
}

export function webmailSite(provider:WebmailProvider,value:string):'mail'|'login'|'unknown'{
 let url:URL;
 try{url=new URL(value);}catch{return 'unknown';}
 if(url.protocol!=='https:'||url.port||url.username||url.password)return 'unknown';
 const {hostname,pathname:path}=url;
 if(provider==='gmail'){
  if(['accounts.google.com','accounts.google.cn'].includes(hostname))return 'login';
  return hostname==='mail.google.com'&&/^\/mail(?:\/|$)/.test(path)?'mail':'unknown';
 }
 if(provider!=='qq')return 'unknown';
 if(['xui.ptlogin2.qq.com','ui.ptlogin2.qq.com','ssl.ptlogin2.qq.com','graph.qq.com','open.weixin.qq.com','login.weixin.qq.com','passport.qq.com','accounts.qq.com'].includes(hostname))return 'login';
 if(!['mail.qq.com','wx.mail.qq.com','w.mail.qq.com'].includes(hostname))return 'unknown';
 if(/^\/(?:cgi-bin\/)?(?:login|logout|loginpage|loginframe|loginproxy)(?:\/|$)/i.test(path))return 'login';
 return /^\/(?:cgi-bin\/)?(?:attachment|download|viewfile|view_file)(?:\/|$)/i.test(path)?'unknown':'mail';
}

type Predicate=(node:ChromeNode)=>boolean;
const attr=(n:ChromeNode|undefined,k:string)=>n?.attrs?.[k]??'';
const id=(n:ChromeNode)=>attr(n,'id');
const role=(n:ChromeNode)=>attr(n,'role');
const classes=(n:ChromeNode,...values:string[])=>attr(n,'class').split(/\s+/).some(v=>values.includes(v));
const qqDate=/^(?:(?:今天|昨天|前天|(?:星期|周)[一二三四五六日天]|(?:\d{4}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?)(?:\s+(?:上午|下午)?\s*\d{1,2}:\d{2}(?::\d{2})?)?|(?:上午|下午)?\s*\d{1,2}:\d{2}|刚刚|\d+\s*(?:分钟|小时)前)$/;
const qqFolder=/^(收件箱|已发送|草稿箱|已删除|垃圾箱|星标邮件|群邮件|订阅邮件)\s*(?:[(（]?[\d,]+\+?[)）]?)?$/;
const clean=(s:string,max:number)=>s.replace(/\s+/g,' ').trim().slice(0,max);
function email(s:string){
 const matches=s.slice(0,512).match(/[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}/gi);
 return matches?.length===1&&matches[0].length<=254?matches[0]:'';
}

// Mail templates pad the preview with repeated invisible characters and
// spaces, sometimes attached to a real line. Preserve ordinary indentation,
// individual word joiners and emoji sequences in both live and saved mail.
export function webmailLine(value:string){
 if(!/[^\s\p{Default_Ignorable_Code_Point}]/u.test(value))return '';
 return value.replace(/[ \u00a0\u00ad\u034f\u200b-\u200d\u2060\ufeff]{4,}/g,(run,start)=>{
  if(!/[^ \u00a0].*[^ \u00a0]/.test(run))return run;
  return start>0&&start+run.length<value.length?' ':'';
 });
}

// Only project visible text. Defer separators until the next piece of content
// so nested layout wrappers and empty table rows cannot accumulate blank lines.
function messageText(root:ChromeNode,visible:Set<ChromeNode>,max=100000,whiteSpace='normal'){
 let out='',gap='';
 function line(paragraph=false){
  if(gap!=='\n\n')gap=paragraph?'\n\n':'\n';
 }
 function write(value:string){
  if(!value)return;
  out+=(out?gap:'')+value;
  gap='';
 }
 function append(n:ChromeNode,inherited:string,ordinal=0){
  if(out.length>=max||!visible.has(n))return;
  const tag=n.tag??'';
  if(tag==='br'){line(gap==='\n');return;}
  // Each cell/item has its own inner block boundaries. Wrapping a label in
  // a div or p must not move it away from its value or list marker.
  if(n!==root&&['td','th','li'].includes(tag)){
   const value=messageText(n,visible,max-out.length,inherited);
   if(!value)return;
   if(tag==='li'){
    line();write((ordinal?ordinal+'. ':'• ')+value);line();
   }else{
    write(value);gap='\t';
   }
   return;
  }
  const paragraph=['p','h1','h2','h3','h4','h5','h6','hr'].includes(tag);
  const block=paragraph||['div','tr','table','ul','ol','pre','section','blockquote','article','header','footer','dt','dd'].includes(tag);
  if(block)line(paragraph);
  const mode=n.style?.['white-space']||(tag==='pre'?'pre':inherited);
  if(n.text){
   const value=n.text.slice(0,max*2).replace(/\r\n?/g,'\n');
   if(['pre','pre-wrap','break-spaces'].includes(mode))write(value);
   else if(mode==='pre-line')write(value.replace(/[^\S\n]+/g,' '));
   else{
    const compact=value.replace(/\s+/g,' ');
    if(!gap&&compact.startsWith(' '))gap=' ';
    write(webmailLine(compact).trim());
    if(!gap&&compact.endsWith(' '))gap=' ';
   }
  }
  let item=0;
  for(const child of n.children??[]){
   append(child,mode,tag==='ol'&&child.tag==='li'&&visible.has(child)?++item:0);
  }
  if(block)line(paragraph);
 }
 append(root,whiteSpace);
 return out.slice(0,max);
}

// QQ's wide inbox uses distinct 20px envelope icons. Inspect only this direct
// provider-owned slot. SVG stays outside the general document traversal.
function qqEnvelope(row:ChromeNode,shell:Set<ChromeNode>,unreadFlag:Predicate){
 if(row.tag!=='div'||!attr(row,'data-mailid')||!Object.hasOwn(row.attrs??{},'data-a11y')||
    !classes(row,'mail-list-page-item')||!classes(row,'mail-list-page-wide-item'))return;
 let node=row;
 for(const name of ['wide-mode-left-wrap','mail-sender','xmail-cmp-mail-icon','xmail-ui-icon']){
  const matches=node.children?.filter(n=>classes(n,name));
  if(matches?.length!==1)return;
  node=matches[0];
  const expected=name==='wide-mode-left-wrap'?'not-shrink '+name:name;
  if(node.tag!=='div'||!shell.has(node)||attr(node,'class').trim()!==expected)return;
 }
 const visibleSvg=(n:ChromeNode)=>n.namespace==='svg'&&!n.unsupported&&!('hidden'in(n.attrs??{}))&&attr(n,'aria-hidden')!=='true'&&
  !Object.keys(n.style??{}).length&&!attr(n,'opacity');
 const icons=node.children?.filter(n=>n.tag==='svg');
 if(icons?.length!==1||!visibleSvg(icons[0])||attr(icons[0],'width')!=='20'||attr(icons[0],'height')!=='20')return;
 const defs=icons[0].children?.filter(n=>n.tag==='defs');
 if(defs?.length!==1||!visibleSvg(defs[0]))return;
 const gradients=defs[0].children?.filter(n=>n.tag==='linearGradient');
 if(gradients?.length!==8||!gradients.every(visibleSvg))return;
 if(unreadFlag(icons[0])||unreadFlag(defs[0])||gradients.some(unreadFlag))return 'Unread';
 const ids=new Set(gradients.map(id));
 return ['Read','Unread'].find(kind=>[...'abcdefgh'].every(letter=>ids.has(kind+'_fill_20_svg__'+letter)));
}

/** Inspect the collector's sanitized tree without reconstructing HTML. Node IDs
 * are valid only in this document. Embedded documents have their own ID space. */
export function readWebmailDocument(provider:WebmailProvider,snapshot:ChromeSnapshot,limit=3000,options:{listOnly?:boolean;captureBody?:(root:ChromeNode,visible:ReadonlySet<ChromeNode>)=>void}={}):WebmailDocument {
 const targets=new Map<string,number>(),rows:WebmailRow[]=[];
 const result:WebmailDocument={state:'unknown',targets,rows};
 const location=webmailSite(provider,snapshot.url);
 if(location!=='mail'){result.state=location;return result;}
 if(snapshot.asset)return result;
 const gmail=provider==='gmail',parents=new Map<ChromeNode,ChromeNode>(),ids=new Set<number>();
 const shell=new Set<ChromeNode>(),visible=new Set<ChromeNode>(),bodies:ChromeNode[]=[];
 let login=false,invalid=false,scrollBlocked=false;
 function ancestor(node:ChromeNode,test:Predicate){
  for(let p=parents.get(node);p;p=parents.get(p))if(test(p))return p;
 }
 // QQ's modern mailbox uses both BEM and camel-case class names. Restrict
 // matching to structural class tokens, never to user-supplied mail text.
 const names=new Map<ChromeNode,string>(),adContainers=new Set<ChromeNode>();
 function qq(n:ChromeNode,pattern:RegExp){
  if(gmail)return false;
  if(!names.has(n))names.set(n,attr(n,'class').replace(/([a-z0-9])([A-Z])/g,'$1-$2').replace(/[-_]+/g,'-').toLowerCase());
  return pattern.test(names.get(n)!);
 }
 const pane=(n:ChromeNode)=>gmail?classes(n,'adn')||!!attr(n,'data-message-id'):
  classes(n,'readmail','mail-list-page-reader-body')||qq(n,/(?:^|[ -])mail-(?:detail|reader|read|view)(?:-panel|-container|-view)?(?: |$)/);
 const body=(n:ChromeNode)=>gmail?classes(n,'a3s')||Object.hasOwn(n.attrs??{},'data-message-body'):
  ['mailContentContainer','qqmail_mail_container','mailContent','readmail_content'].includes(id(n))||
  Object.hasOwn(n.attrs??{},'data-mail-body')||
  // In QQ's split view the scrollable reader contains both the envelope
  // and the letter. Only its inner mail-detail-content is the body.
  !(classes(n,'mail-reader-body')&&classes(n,'ui-float-scroll-body'))&&qq(n,/(?:^|[ -])mail-(?:(?:reader|read|detail|view)-(?:content|body)|body)(?: |$)/)||
  classes(n,'mail-content')&&!!ancestor(n,p=>pane(p)||id(p)==='readmail_table');
 function visit(n:ChromeNode,depth:number,parent?:ChromeNode,inBody=false,form=false){
  if(invalid)return;
  if(depth>CHROME_LIMITS.depth||ids.size>=CHROME_LIMITS.nodes||!Number.isSafeInteger(n.id)||n.id<=0||ids.has(n.id)){invalid=true;return;}
  ids.add(n.id);
  const tag=n.tag??'',a=n.attrs??{},style=n.style;
  if(parent)parents.set(n,parent);
  if('hidden'in a||'inert'in a||a['aria-hidden']==='true'||style?.display==='none'||['hidden','collapse'].includes(style?.visibility??'')||style?.opacity==='0')return;
  if(!inBody&&(tag==='input'&&(a.type==='password'||a.id==='identifierId')||
     ['login_div','qrlogin','login_frame'].includes(a.id)||tag==='iframe'&&a.name==='login_frame'||
     !gmail&&classes(n,'xmail-cmp-login-iframe-wrap')&&ancestor(n,p=>classes(p,'login-page'))))login=true;
  const editor=tag==='textarea'||role(n)==='textbox'||'contenteditable'in a&&a.contenteditable!=='false'||
   classes(n,'editable','mail-compose','compose-editor','editor-content')||
   qq(n,/(?:^|[ -])(?:compose-editor|rich-editor|mail-compose|reply-editor|editor-content)(?:[ -]|$)/);
  const dialog=n.modal||tag==='dialog'||['dialog','alertdialog'].includes(role(n))||a['aria-modal']==='true';
  if(!gmail&&(editor||dialog||n.unsupported?.endsWith('：dialog')))scrollBlocked=true;
  if(n.unsupported||n.namespace==='svg'||n.frameDocumentId||dialog||editor||
   ['iframe','input','select','option','script','style','template','object','embed'].includes(tag))return;
  if(!inBody&&qq(n,/(?:^|[ -])(?:ads?|advert(?:isement)?|sponsored|promotion)(?:[ -]|$)/)){
   // An ad can look like an ordinary row except for a deeply nested badge.
   for(let p=parent;p&&!adContainers.has(p);p=parents.get(p))adContainers.add(p);
   return;
  }
  if(tag==='form'&&(gmail||a.id!=='formlist'))form=true;
  if(!inBody&&!form){
   if(body(n)){inBody=true;bodies.push(n);}
   else if(tag==='blockquote'||classes(n,'gmail_quote'))return;
   else if(tag)shell.add(n);
  }
  if(!form)visible.add(n);
  for(const child of n.children??[])visit(child,depth+1,n,inBody,form);
 }
 for(const n of snapshot.nodes)visit(n,0);
 if(invalid||login){result.state=login?'login':'unknown';return result;}
 const ui=[...shell];
 function within(root:ChromeNode){
  const items:ChromeNode[]=[];
  function walk(n:ChromeNode){if(!shell.has(n))return;items.push(n);n.children?.forEach(walk);}
  walk(root);return items;
 }
 function text(node?:ChromeNode,max=512){
  let out='';
  function append(n:ChromeNode){
   if(out.length>max*2||!visible.has(n)||n.tag&&!shell.has(n))return;
   const block=['p','div','li','tr','h1','h2','h3','pre','section','blockquote'].includes(n.tag??'');
   if(n.tag==='br'||block&&out&&!out.endsWith('\n'))out+='\n';
   if(n.text)out+=n.text.slice(0,max*2).replace(/[\t\r ]+/g,' ');
   n.children?.forEach(append);
   if(block&&out&&!out.endsWith('\n'))out+='\n';
  }
  if(node)append(node);
  return clean(out,max);
 }
 const sender=(n?:ChromeNode)=>{
  const name=text(n,320),address=email(attr(n,'title'));
  return !address||name.includes(address)?name:clean(name?name+' <'+address+'>':address,320);
 };
 const date=(n?:ChromeNode)=>clean(attr(n,'title')||text(n,128),128);
 function source(nodes:ChromeNode[]){
  for(const k of gmail?['data-legacy-thread-id','data-thread-id','data-thread-perm-id']:['data-mail-id','data-mailid','data-message-id']){
   const value=attr(nodes.find(n=>attr(n,k)),k);
   if(value)return value;
  }
  return '';
 }
 const listRoot=(n:ChromeNode)=>gmail?classes(n,'zt','ae4'):
  ['list','formlist','mailList'].includes(id(n))||qq(n,/(?:^|[ -])(?:mail|email|message)-?(?:list(?:-container|-body|-wrap|-view|-panel|-content)?|table|items)(?: |$)/);
 const namedRow=(n:ChromeNode)=>gmail?n.tag==='tr'&&classes(n,'zA')||role(n)==='row'&&!!ancestor(n,p=>role(p)==='main'):
  qq(n,/(?:^|[ -])(?:mail|email|message)-?(?:list-?)?(?:item|row|cell)(?:-unread|-read|-selected|-active)?(?: |$)/)||
  (n.tag==='table'&&classes(n,'i')||['listitem','row'].includes(role(n))||!!attr(n,'data-mail-id')||!!attr(n,'data-mailid'))&&!!ancestor(n,listRoot);
 const disabled=(n:ChromeNode)=>attr(n,'aria-disabled')==='true'||'disabled'in(n.attrs??{})||
  classes(n,'disabled','is-disabled','T-I-JE')||n.style?.['pointer-events']==='none';
 const interactive=(n:ChromeNode)=>['a','button','label'].includes(n.tag??'')||['button','link'].includes(role(n));
 // Message content can contain convincing copies of provider classes. Exclude
 // the entire reader, including headers, attachment names and unrecognized parts.
 const reader=(n:ChromeNode)=>pane(n)||n.tag==='article'||role(n)==='article'||
  ['readmail_table','attachlist','mailSubject','sendarea'].includes(id(n))||
  classes(n,'aQH','aZo','hP','mail-attachment','attachment-list','mail-attachments','attachment-item','mail-content-body','mail-content-container','mail-read-body');
 const outsideReader=(n:ChromeNode)=>!reader(n)&&!ancestor(n,reader);
 if(!bodies.length&&ui.some(n=>gmail?n.tag==='h2'&&classes(n,'hP'):
  id(n)==='readmail_table'||['mailSubject','subject'].includes(id(n))&&!ancestor(n,namedRow)))return result;

 // The collector may strip data-mail-id, and virtualized groups can contain
 // only positioned divs. Require a mailbox list or both an inbox heading and
 // mail count before inferring a row from date, sender and subject columns.
 const leaves=new Map<ChromeNode,string>(),inferred=new Set<ChromeNode>();
 const navigation=(n:ChromeNode)=>role(n)==='navigation'||!gmail&&(n.tag==='nav'||qq(n,/(?:^|[ -])(?:sidebar|folder-list|folder-tree)(?: |$)/));
 const headers=new Set<ChromeNode>(),totals=new Map<ChromeNode,number>();
 const virtual=(n:ChromeNode)=>qq(n,/(?:^|[ -])(?:virtual-(?:list|scroll|scroller)|recycle-scroller)(?:-container|-wrapper)?(?: |$)/);
 const decoration=/^(?:未读|已读|有附件|附件|星标|标为已读|标为未读|更多|[-—|]|\d+)$/;
 let inbox=false;
 if(!gmail){
  for(const n of ui){
   const leaf=!n.children?.some(child=>shell.has(child));
   // "共 1,220 封" may be split across three nodes.
   if(!leaf&&!n.children?.some(c=>c.text?.includes('共')||c.children?.some(t=>t.text?.trim()==='共')))continue;
   const value=text(n,leaf?800:80);
   if(!value)continue;
   if(leaf)leaves.set(n,value);
   const match=/^(收件箱\s*)?共\s*(\d{1,3}(?:[,，]\d{3})+|\d+)\s*封(?:邮件)?$/.exec(value);
   const count=match?Number(match[2].replace(/[,，]/g,'')):undefined;
   const label=!!match?.[1]||qqFolder.exec(value)?.[1]==='收件箱';
   if((count===undefined&&!label)||!outsideReader(n)||namedRow(n)||ancestor(n,namedRow))continue;
   if(label&&!ancestor(n,p=>p.tag==='aside'||navigation(p))&&n.tag!=='aside'&&!navigation(n))inbox=true;
   if(count!==undefined&&Number.isSafeInteger(count)){
    totals.set(n,count);
    for(let p=parents.get(n);p&&p.tag!=='body';p=parents.get(p))headers.add(p);
   }
  }
  for(const [n,value] of leaves){
   if(!qqDate.test(value)||!outsideReader(n)||ancestor(n,p=>namedRow(p)||interactive(p)||p.tag==='nav'||p.tag==='aside'))continue;
   const root=ancestor(n,p=>listRoot(p)||inbox&&totals.size>0&&(virtual(p)||['list','grid','table'].includes(role(p))||p.tag==='main'||role(p)==='main'||headers.has(p)));
   if(!root)continue;
   for(let p=parents.get(n);p&&p!==root;p=parents.get(p)){
    const tag=p.tag??'';
    if(!['div','tr','li'].includes(tag)||interactive(p))continue;
    const parent=parents.get(p);
    const typed=['row','listitem'].includes(role(p))||p.style?.position==='absolute'||
     qq(p,/(?:^|[ -])(?:item-view|virtual-item|list-item|item-row)(?: |$)/);
    if(!typed&&!parent?.children?.some(other=>other!==p&&shell.has(other)&&other.tag===tag&&(other.children?.length??0)>=2))continue;
    const fields=within(p).filter(c=>leaves.has(c)&&!decoration.test(leaves.get(c)!));
    if(fields.length>8||fields.filter(c=>qqDate.test(leaves.get(c)!)).length!==1)break;
    if(fields.length>=3){inferred.add(p);break;}
   }
  }
 }
 const row=(n:ChromeNode)=>inferred.has(n)||namedRow(n);
 const seen=new Set<string>(),rowNodes:ChromeNode[]=[];
 for(const item of ui){
  if(rows.length>=Math.min(limit+1,!gmail&&inbox&&totals.size?3000:150))break;
  if(!row(item)||adContainers.has(item)||!outsideReader(item)||ancestor(item,row))continue;
  if(!gmail&&!inferred.has(item)&&!ancestor(item,listRoot)&&!(inbox&&totals.size))continue;
  const cells=within(item);
  if(!gmail&&cells.some(n=>/^(?:广告|推广|赞助|sponsored|ad)$/i.test(leaves.get(n)||attr(n,'aria-label')||attr(n,'title'))))continue;
  const linked=!gmail&&cells.some(n=>n.tag==='a'||role(n)==='link'||'download'in(n.attrs??{}));
  if(linked&&inferred.has(item))continue;
  // Unread Gmail rows repeat the title in the sender cell's offscreen
  // .afn description. Only the subject cell can be targeted. Prefer the
  // outer .bog over its nested .bqe, preserving the wrapper checks below.
  const titleCells=gmail?cells.filter(n=>classes(n,'bog','bqe','y6')&&!ancestor(n,p=>classes(p,'afn'))):[];
  let subject=gmail?titleCells.find(n=>classes(n,'bog'))||titleCells.find(n=>classes(n,'bqe'))||
   titleCells.find(n=>classes(n,'y6')):cells.find(n=>qq(n,/(?:^|[ -])(?:subject|topic|title)(?:-text|-value)?(?: |$)/)||
   (n.tag==='b'||n.tag==='u'||classes(n,'tt'))&&!!ancestor(n,p=>classes(p,'gt')))||cells.find(n=>classes(n,'gt'));
  let from=gmail?cells.filter(n=>classes(n,'zF','yP')).at(-1)||cells.find(n=>classes(n,'yW')):
   cells.find(n=>qq(n,/(?:^|[ -])(?:sender|from|author|nickname)(?:-name|-text|-address)?(?: |$)/)||
    classes(n,'tf')&&!!ancestor(n,p=>classes(p,'l')))||cells.find(n=>classes(n,'l','tl'));
  const time=cells.find(n=>!!attr(n,'title')&&ancestor(n,p=>classes(p,gmail?'xW':'dt')))||cells.find(n=>n.tag==='time'||
   classes(n,gmail?'xW':'dt')||qq(n,/(?:^|[ -])(?:time|date|datetime)(?:-text)?(?: |$)/))||
   cells.find(n=>qqDate.test(leaves.get(n)??''));
  let preview=cells.find(n=>gmail?classes(n,'y2'):qq(n,/(?:^|[ -])(?:summary|preview|snippet|abstract|digest|brief|description|graytext)(?:-text)?(?: |$)/));
  if(!gmail&&time&&(!subject||!from)){
   const fields=cells.filter(n=>leaves.has(n)&&![subject,from,time,preview].includes(n)&&
    !ancestor(n,p=>p===subject||p===from||p===time||p===preview||interactive(p))&&!interactive(n)&&
    !decoration.test(leaves.get(n)!));
   from??=fields.shift();subject??=fields.shift();preview??=fields.shift();
  }
  if(!subject&&!from||inferred.has(item)&&(!subject||!from||!time))continue;
  const summary={subject:text(subject)||clean(attr(subject,'title'),512),from:sender(from),date:date(time),preview:text(preview,800).replace(/^[-–—]\s*/,'')};
  const key=webmailKey(provider,source(cells),summary);
  if(!gmail)rowNodes.push(item);
  if(seen.has(key)){targets.delete(key);result.subjectIds?.delete(key);continue;}
  seen.add(key);
  const hint=(n:ChromeNode)=>attr(n,'aria-label')||attr(n,'title')||attr(n,'alt');
  const bold=(n?:ChromeNode)=>!!n&&(n.tag==='b'||n.tag==='strong'||n.style?.['font-weight']==='bold'||Number(n.style?.['font-weight'])>=600);
  const field=(n:ChromeNode)=>n===subject||n===from||n===time||n===preview;
  const compact=!gmail&&classes(item,'mail-list-item-compact');
  const unreadFlag=(n:ChromeNode)=>qq(n,/(?:^|[ -])(?:unread|un-read)(?:[ -]|$)/)||/^(?:未读(?:邮件)?|标记?为已读)$/.test(hint(n));
  const envelope=compact?qqEnvelope(item,shell,unreadFlag):undefined;
  const read=compact?envelope==='Read':attr(item,'data-read')==='true'||attr(item,'data-unread')==='false'||(gmail?classes(item,'yO'):
   classes(item,'is-read','read','mail-list-item-read','mail-list-item--read','mail-item--read')||cells.some(n=>
    (n.tag==='i'||n.tag==='button'||role(n)==='button'||role(n)==='img')&&
    /^(?:已读(?:邮件)?|标记?为未读)$/.test(hint(n))&&!field(n)&&!ancestor(n,field)));
  const unread=envelope==='Unread'||attr(item,'data-unread')==='true'||attr(item,'data-read')==='false'||
   (gmail?classes(item,'zE')||cells.some(n=>classes(n,'zF')):classes(item,'M')||
   cells.some(unreadFlag)||bold(from)&&bold(subject)&&(compact||!read));
  const hasAttachments=cells.some(n=>classes(n,'yE','aZo')||qq(n,/(?:^|[ -])(?:attachment|attach|paperclip)(?:[ -]|$)/)||
    /^(?:(?:有|包含|带)?\s*(?:\d+\s*个)?附件|has attachment)$/i.test(hint(n)));
  rows.push({key,...summary,unread,hasAttachments});
  // Absence of an unread icon is not proof. Background retrieval requires
  // positive read evidence on the current live row as well as the archive.
  if(!unread&&read){
   (result.confirmedRead??=new Set()).add(key);
  }
  if((!gmail||subject)&&!linked&&['div','li','tr','table'].includes(item.tag??'')&&!interactive(item)&&!disabled(item)&&!ancestor(item,n=>interactive(n)||disabled(n))){
   // Gmail's row midpoint can land on another control or a non-opening
   // preview. Use the provider's plain subject span when it is available.
   if(gmail&&subject?.tag==='span'&&classes(subject,'bog','bqe')){
    // Gmail wraps subjects in a div.xS[role=link]. Only exempt
    // that grid cell's provider wrapper. Never click the wrapper itself.
    const title=parents.get(subject),inner=title&&parents.get(title);
    const wrap=inner&&parents.get(inner),outer=wrap&&parents.get(wrap);
    const cell=outer?.tag==='div'&&!role(outer)?parents.get(outer):outer;
    const inboxWrapper=item.tag==='tr'&&classes(item,'zA')&&role(item)==='row'&&
     title?.tag==='div'&&classes(title,'y6')&&inner?.tag==='div'&&wrap?.tag==='div'&&
     classes(wrap,'xS')&&role(wrap)==='link'&&cell?.tag==='td'&&role(cell)==='gridcell'&&parents.get(cell)===item&&
     !['href','download','contenteditable'].some(k=>k in (wrap.attrs??{}))?wrap:undefined;
    if(!interactive(subject)&&!disabled(subject)&&!ancestor(subject,n=>disabled(n)||interactive(n)&&n!==inboxWrapper)&&
       !within(subject).some(n=>interactive(n)||disabled(n)))targets.set(key,subject.id);
   }else targets.set(key,item.id);
   if(subject&&targets.has(key))(result.subjectIds??=new Map()).set(key,subject.id);
  }
 }
 const accountHeader=(n:ChromeNode)=>n.tag==='header'||role(n)==='banner'||
  qq(n,/(?:^|[ -])(?:header|user-(?:info|avatar|addr|email)|account-(?:info|avatar|email|address)|topbar)(?:[ -]|$)/);
 const unsafeAccount=(n:ChromeNode)=>row(n)||listRoot(n)||reader(n)||virtual(n)||['tr','li'].includes(n.tag??'')||
  ['row','option','listitem','listbox'].includes(role(n))||qq(n,/(?:^|[ -])(?:sender|from|subject|preview|suggestion|search)(?:[ -]|$)/);
 const accounts=ui.filter(n=>gmail?outsideReader(n)&&!!ancestor(n,p=>id(p)==='gb')&&/^Google (Account|帐号|账号|帐户|帳號|帳戶)/i.test(attr(n,'aria-label')):
  (id(n)==='useraddr'||accountHeader(n)||!!ancestor(n,accountHeader))&&!unsafeAccount(n)&&!ancestor(n,unsafeAccount));
 // Never fold the contents of a nested sender, suggestion or message into its header.
 const addresses=new Set(accounts.map(n=>email(attr(n,'aria-label'))||email(attr(n,'title'))||
  email(gmail?text(n):n.text??n.children?.filter(c=>!c.tag).map(c=>c.text).join(' ')??'')).filter(Boolean));
 if(addresses.size===1)result.address=[...addresses][0];
 // QQ now defaults to a first-party QR panel. The other login method
 // attaches login_frame only after the user switches tabs. Never infer a
 // login from text in a received message or from a different signed-in user.
 if(!gmail&&!addresses.size&&!rows.length&&!bodies.length&&!ui.some(n=>reader(n)||listRoot(n))&&
    ui.some(n=>role(n)==='tablist'&&attr(n,'aria-label')==='登录方式'&&
     within(n).filter(child=>role(child)==='tab').map(child=>text(child,32).replace(/\s/g,'')).join('|')==='QQ邮箱登录|QQ登录|微信登录')){
  result.state='login';
  return result;
 }
 const folder=ui.find(n=>gmail?n.tag==='a'&&!!ancestor(n,navigation)&&(attr(n,'aria-current')==='page'||!!ancestor(n,p=>classes(p,'ain'))):
  (id(n)==='folder_1'||!!ancestor(n,navigation))&&outsideReader(n)&&
   (qq(n,/(?:^|[ -])(?:active|selected)(?: |$)/)||['page','true'].includes(attr(n,'aria-current'))||attr(n,'aria-selected')==='true'));
 if(folder){
  const name=text(folder,100);
  result.folder=qqFolder.exec(name)?.[1]||name.replace(/\s*[(（]\d+\+?[)）]$/,'');
 }else if(inbox&&totals.size)result.folder='收件箱';
 if(!gmail&&result.folder==='收件箱'){
  const counts=new Set([...totals].filter(([n])=>!ancestor(n,row)).map(([,count])=>count));
  const count=counts.size===1?[...counts][0]:undefined;
  if(count!==undefined&&count>=rows.length&&(rows.length||count===0))result.total=count;
 }
 const list=rows.length>0||result.total===0||ui.some(n=>listRoot(n)&&attr(n,'aria-busy')!=='true'&&
  (/^(?:empty inbox|no (?:messages|mail)(?: in [^.!]+)?|(?:收件箱|当前文件夹)?(?:暂无|没有)(?:任何)?邮件)[.!。！]?$/i.test(text(n))||
   within(n).some(c=>classes(c,'mail-list-empty','empty-state'))));
 if(list)result.state='list';
 // Background collection never inspects message contents.
 if(options.listOnly&&bodies.length)return {...result,state:'message'};
 const content=bodies.at(-1);
 if(content){
  const parent=ancestor(content,pane);
  const scope=parent?within(parent):ui.filter(n=>!row(n)&&!ancestor(n,row));
  const modern=!gmail&&parent&&classes(parent,'mail-list-page-reader-body');
  const subject=modern?scope.find(n=>classes(n,'mail-subject-text')&&!!ancestor(n,p=>classes(p,'mail-detail-subject'))):gmail?ui.find(n=>n.tag==='h2'&&classes(n,'hP')):
   scope.find(n=>['subject','mailSubject'].includes(id(n))||classes(n,'mail-detail-subject','mail-read-subject','mail-subject','subject')||!!parent&&qq(n,/(?:^|[ -])(?:subject|title)(?:-text)?(?: |$)/));
  const envelope=modern?scope.find(n=>classes(n,'mail-detail-basic')):undefined;
  const first=envelope&&within(envelope).find(n=>classes(n,'basic-body-item'));
  const from=modern?first&&within(first).find(n=>classes(n,'cmp-account-nick')&&!!ancestor(n,p=>classes(p,'xmail-cmp-account'))):scope.find(n=>gmail?classes(n,'gD','go'):['from','sendmail'].includes(id(n))||classes(n,'mail-detail-sender','mail-read-sender','mail-sender','sender')||!!parent&&qq(n,/(?:^|[ -])(?:sender|from)(?:-name)?(?: |$)/));
  if(subject||from){
   const time=modern?envelope&&within(envelope).find(n=>classes(n,'time-text')&&!!ancestor(n,p=>classes(p,'basic-time-wrap'))):scope.find(n=>n.tag==='time'||(gmail?classes(n,'g3'):['sendtime','sendTime'].includes(id(n))||classes(n,'mail-detail-time','mail-read-time','mail-time')||!!parent&&qq(n,/(?:^|[ -])(?:date|time)(?: |$)/)));
   const names=scope.filter(n=>gmail?classes(n,'aV3')&&!!ancestor(n,p=>classes(p,'aQH','aZo')):
    classes(n,'mail-attachment-name')||classes(n,'name','attachment-name','file-name')&&!!ancestor(n,p=>id(p)==='attachlist'||classes(p,'attachlist','attachment-list','attachment-item')));
   const summary={subject:text(subject),from:sender(from),date:date(time)};
   const key=webmailKey(provider,source([...(subject?[subject]:[]),...(parent?[parent]:[]),content]),summary);
   result.state='message';
   result.message={key,...summary,text:messageText(content,visible),attachments:names.slice(0,64).map(n=>text(n,255)).filter(Boolean)};
   options.captureBody?.(content,visible);
  }
 }
 if(result.state==='unknown')return result;
 if(!gmail&&result.state==='list'&&result.address&&result.folder==='收件箱'&&rowNodes.length&&
    !scrollBlocked&&!bodies.length&&!ui.some(n=>reader(n)&&!ancestor(n,row))){
  // The collector reports scrollTop but not scrollHeight. Use the nearest
  // shared vertical pane, never the document, a sidebar, or an arbitrary row.
  const scrollPane=(n:ChromeNode)=>{
   if(!['main','section','div','ul'].includes(n.tag??'')||navigation(n)||interactive(n)||disabled(n))return false;
   const overflow=n.style?.['overflow-y']||n.style?.overflow?.split(/\s+/).at(-1);
   // XMail omits computed overflow and height in projected documents.
   // Only the inbox list may own this pane. The reader has the same class.
   const floatList=classes(n,'ui-float-scroll-body')&&classes(parents.get(n)??n,'xmail-ui-float-scroll')&&
    !!ancestor(n,p=>classes(p,'mail-list-page-items'));
   return overflow?/^(auto|scroll|overlay)$/.test(overflow):floatList||virtual(n)||(n.scrollTop??0)>0;
  };
  const pane=ancestor(rowNodes[0],scrollPane);
  if(pane&&(result.total!==undefined||((pane.scrollTop??0)>0&&classes(pane,'ui-float-scroll-body')&&
     !!ancestor(pane,p=>classes(p,'mail-list-page-items'))))&&rowNodes.every(n=>ancestor(n,scrollPane)===pane)){
   const top=pane.scrollTop??0,raw=pane.style?.height??'';
   const height=/^\d+(?:\.\d+)?px$/.test(raw)?parseFloat(raw):400;
   if(Number.isFinite(top)&&top>=0&&top<9_990_000&&height>=60&&height<=10000){
    const step=Math.floor(height*0.8);
    // Bounded estimate only. The host stops when the site clamps scrollTop.
    const max=Math.max(top+step,Math.min(10_000_000,(result.total??3000)*120));
    result.scroll={nodeId:pane.id,top,max,step};
   }
  }
 }

 // URLs are deliberately removed by the collector. Only the provider's own
 // navigation and toolbar controls with unambiguous labels may be targeted.
 const labels={
  compose:/^(compose|写信|撰写|写邮件|新邮件)$/i,
  inbox:/^(inbox|收件箱|收信)(?:[,， ]*[(（]?\d+\+?[)）]?\s*(unread( messages?)?|封未读邮件)?)?$/i,
  next:/^(older|next( page)?|下一页|下页|较旧(?:的邮件)?|较早(?:的邮件)?|更早)$/i,
  previous:/^(newer|previous( page)?|上一页|上页|较新(?:的邮件)?|更新)$/i
 };
 for(const n of ui){
  if(!interactive(n)||n.tag==='label'||disabled(n)||row(n)||!outsideReader(n)||
   ancestor(n,p=>row(p)||disabled(p)||interactive(p)))continue;
  if(n.tag==='button'&&attr(n,'type')!=='button'&&(attr(n,'type')||ancestor(n,p=>p.tag==='form')))continue;
  if('download'in(n.attrs??{})||'formaction'in(n.attrs??{})||!['','#','#inbox'].includes(attr(n,'href')))continue;
  const nav=!!ancestor(n,navigation);
  const sidebar=!ancestor(n,p=>role(p)==='main'||p.tag==='article'||p.tag==='form');
  const pager=list&&!!ancestor(n,p=>role(p)==='toolbar'||classes(p,'aqK','pagination','mail-pagination','mail-list-toolbar'));
  const words=[attr(n,'aria-label'),attr(n,'data-tooltip'),attr(n,'title'),text(n)].map(s=>clean(s,512)).filter(s=>/[a-z\u3400-\u9fff]/i.test(s));
  if(!words.length)continue;
  const matches=(name:keyof typeof labels)=>words.every(v=>labels[name].test(v));
  if(sidebar&&matches('inbox')&&(gmail?nav&&n.tag==='a':nav||['folder_1','readmailbtn'].includes(id(n))))targets.set('inbox',n.id);
  if(sidebar&&matches('compose')&&(gmail?role(n)==='button'&&(classes(n,'T-I-KE')||nav):nav||id(n)==='composebtn'))targets.set('compose',n.id);
  if(matches('next')&&(pager||list&&(gmail?classes(n,'amD','amJ'):id(n)==='nextpage')))targets.set('next',n.id);
  if(matches('previous')&&(pager||list&&(gmail?classes(n,'amD','amJ'):['prevpage','prepage'].includes(id(n)))))targets.set('previous',n.id);
 }
 result.next=targets.has('next');result.previous=targets.has('previous');
 return result;
}
