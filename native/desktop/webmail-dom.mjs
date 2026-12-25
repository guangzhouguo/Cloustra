// Serialized into an isolated world on a verified provider page. Keep the function
// self-contained. Never follow links from messages, copy login fields, or return HTML.
export function webmailDOM(provider,action='read',key='',readLimit=3000){
 const gmail=provider==='gmail',reading=action==='read';
 const empty=state=>reading?{state,rows:[]}:false;
 if(!gmail&&provider!=='qq')return empty('unknown');
 const bodySelector=gmail?'.a3s, [data-message-body]':
  '#mailContentContainer, #qqmail_mail_container, #mailContent, #readmail_content, .mail-detail-content, .mail-read-content, .mail-body, .mail-detail .mail-content, .mail-read .mail-content, [data-mail-body]';
 const excluded=bodySelector+', [contenteditable]:not([contenteditable="false"]), [role="dialog"], .gmail_quote, blockquote';
 const all=(root,selector)=>Array.from(root.querySelectorAll(selector));
 const visible=node=>!node.closest('[hidden],[inert],[aria-hidden="true"]')&&
  node.checkVisibility({visibilityProperty:true,opacityProperty:true})&&node.getClientRects().length>0;
 const ui=(root,selector)=>all(root,selector).filter(n=>!n.closest(excluded)&&visible(n));
 const first=(root,selector)=>ui(root,selector)[0];
 const clean=(value,max=512)=>(value||'').replace(/\s+/g,' ').trim().slice(0,max);
 const text=(node,max)=>clean(node?.innerText,max);
 const attr=(node,name)=>node?.getAttribute?.(name)||'';

 // Only inspect the provider's application frame. Email body frames are text-only.
 const docs=[document],appFrame=gmail?'iframe#canvas_frame':'iframe#mainFrame, iframe[name="mainFrame"]';
 if(window===window.top){
  for(const frame of ui(document,appFrame)){
   if(frame.contentDocument)docs.push(frame.contentDocument);
  }
 }else{
  // A direct cross-origin QQ mainFrame may be invoked separately after
  // the desktop has verified both the frame's URL and the parent mailbox.
  const frame=window.frameElement;
  const allowed=frame?frame.matches(appFrame)&&!frame.closest(excluded)&&visible(frame):!gmail&&window.name==='mainFrame';
  if(window.parent!==window.top||!allowed)return empty('unknown');
 }
 const login='input[type="password"],input#identifierId,iframe#login_frame,iframe[name="login_frame"],#login_div,#qrlogin';
 if(docs.some(doc=>all(doc,login).some(n=>!n.closest(bodySelector)&&visible(n))))return empty('login');

 function addressOf(value){
  const matches=clean(value).match(/[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}/gi);
  return matches?.length===1&&matches[0].length<=254?matches[0]:'';
 }
 function sender(node){
  const name=text(node,320);
  const email=addressOf(attr(node,'email')||attr(node,'data-email')||attr(node,'title'));
  if(!email||name.includes(email))return name;
  return clean(name?name+' <'+email+'>':email,320);
 }
 const dateOf=node=>clean(attr(node,'title')||text(node,128),128);

 // Keep provider IDs inside the page. A recycled virtual row must still describe
 // the requested thread when re-read. Never interpolate an incoming key into CSS.
 function opaqueKey(id,summary){
  const source=id?'id:'+id:'row:'+JSON.stringify(summary);
  let a=2166136261,b=5381;
  for(let i=0;i<source.length;i++){
   a=Math.imul(a^source.charCodeAt(i),16777619);
   b=Math.imul(b,33)^source.charCodeAt(i);
  }
  return provider+'-'+(a>>>0).toString(36)+'-'+(b>>>0).toString(36);
 }
 function mailID(root){
  const attrs=gmail?['data-legacy-thread-id','data-thread-id','data-thread-perm-id']:['data-mail-id','data-mailid','mailid','data-message-id'];
  for(const name of attrs){
   const id=attr(root,name)||attr(root.querySelector('['+name+']'),name);
   if(id)return id;
  }
  return gmail?'':attr(root.querySelector('input[type="checkbox"][name="mailid"]'),'value');
 }

 // QQ's new inbox uses grouped, recycled divs. Its build-specific CSS names
 // aren't a contract. Use the inbox chrome, not arbitrary page text, as a
 // prerequisite for the structural path. Never inspect a message as a list.
 const ignore='article, [role="article"], [role="textbox"], dialog, [aria-modal="true"], form:not(#formlist), .mail-read, .mail-detail, .mail-content-container, .mail-reply-editor-wrap, .xmail-cmp-editor-content, .mail-attachment, .attachment-list, [download], [formaction]';
 const datePattern=/^(?:(?:今天|昨天|前天|星期[一二三四五六日天]|周[一二三四五六日天])\s*|(?:\d{2,4}[./年-])?\d{1,2}[./月-]\d{1,2}日?\s*)?(?:上午|下午)?\s*(?:\d{1,2}[:：]\d{2}(?::\d{2})?)?$/;
 const isDate=s=>s.length>0&&s.length<32&&datePattern.test(s);
 const selectorCheck='input[type="checkbox"],[role="checkbox"],[class*="checkbox" i],[class*="check-box" i]';
 const reject=element=>element.closest(excluded+', '+ignore);
 function visibleText(root,limit=25000){
  const walker=root.ownerDocument.createTreeWalker(root,4);
  const parts=[];
  for(let n=walker.nextNode(),i=0;n&&i<limit;n=walker.nextNode(),i++){
   const el=n.parentElement;
   if(!el||el.closest('script,style,noscript,template,svg,textarea,select,option'))continue;
   const s=clean(n.nodeValue,800);
   if(s)parts.push({el,s});
  }
  return parts;
 }
 function qqHeader(doc){
  if(!doc.body)return;
  const parts=visibleText(doc.body);
  const badge=/^共\s*([\d,，]+)\s*封(?:邮件)?$/;
  const getLabel=re=>parts.find(({el,s})=>re.test(s)&&!reject(el)&&!el.closest('tr,[role="row"],[role="listitem"],.mail-item,.mail-list-item')&&visible(el));
  const heading=getLabel(/^收件箱(?:\s*[(（]?\d+\+?[)）]?)?$/);
  const compose=getLabel(/^(写信|写邮件)$/);
  let count=getLabel(badge)?.s;
  if(!count){
   const start=getLabel(/^共$/);
   if(start){
    for(let el=start.el,i=0;el&&i<3;el=el.parentElement,i++){
     const value=text(el,60);
     if(badge.test(value)){count=value;break;}
    }
   }
  }
  const total=count?.match(badge)?.[1];
  const root=first(doc,'main,[role="main"],.mail-list,.qm-mail-list,[class*="mail-list-wrap"],[class*="mail-list-container"]');
  const sidebar=first(doc,'aside,nav,[role="navigation"],.mail-sidebar,[class*="sidebar"],[class*="folder-list"]');
  const inboxTitle=ui(doc,'h1,h2,[role="heading"],[class*="list-title"],[class*="folder-title"]').find(el=>!reject(el)&&/^收件箱(?:\s|$)/.test(text(el)));
  const activeInbox=!!inboxTitle||parts.some(({el,s})=>s==='收件箱'&&el!==heading?.el&&!reject(el)&&!el.closest('article,a[href*="readmail"],.mail-list-item')&&visible(el));
  const shell=!!(heading&&activeInbox&&(total||root&&sidebar&&compose));
  const headers=ui(doc,'header,[role="banner"],[class*="header"],[class*="account"],[class*="user-info"],[class*="user-email"],[class*="user-addr"],#useraddr');
  let address='';
  for(const el of headers){
   if(reject(el)||el.closest('tr,[role="row"],.mail-list-item,.mail-item, .mail-list, [class*="list-item"]'))continue;
   address=addressOf(text(el,512))||addressOf(attr(el,'title'))||addressOf(attr(el,'aria-label'));
   if(address)break;
  }
  if(!address&&shell){
   // In the compact header the current account is a plain sibling of the
   // display name. No addresses from message rows or search suggestions.
   for(const {el,s} of parts.slice(0,32)){
    if(el===compose?.el||el===heading?.el)break;
    if(!/@(?:qq|foxmail|vip\.qq)\.com\b/i.test(s)||reject(el)||el.closest('main,tr,li,[role="row"],[role="option"],[role="listitem"]')||!visible(el))continue;
    address=addressOf(s);if(address)break;
   }
  }
  return {parts,address,shell,total:total?Number(total.replace(/[,，]/g,'')):undefined};
 }
 const modern=!gmail&&docs.length===1&&document.body&&!document.querySelector('#formlist, #list table.i')?qqHeader(document):undefined;
 const accounts=gmail?'#gb [aria-label*="Google Account" i], #gb [aria-label*="Google 帐号"], #gb [aria-label*="Google 账号"], #gb [aria-label*="Google 帐户"], #gb [aria-label*="Google 帳號"], #gb [aria-label*="Google 帳戶"]':
  '#useraddr, #addrinfo .email, .mail-header .account-address, .account-info .account-email';
 // Dedicated native tabs only need an identity match. Do this in the
 // isolated world, without exporting an address or parsing any message.
 if(action==='verify'||action==='verifiedCompose'){
  const candidates=new Set();
  if(modern?.address)candidates.add(modern.address.toLowerCase());
  for(const element of ui(document,accounts)){
   if(reject(element)||element.closest('tr,[role="row"],.mail-list-item,.mail-item'))continue;
   const address=addressOf(attr(element,'aria-label')||text(element)||attr(element,'title'));
   if(address)candidates.add(address.toLowerCase());
  }
  if(!candidates.size)return false;
  if(candidates.size!==1||!candidates.has(key))return action==='verify'?'mismatch':false;
  if(action==='verify')return true;
  action='compose';
  // Returning to a draft must never create another editor.
  if(docs.some(doc=>all(doc,'[contenteditable="true"],[role="dialog"],textarea').some(visible)))return false;
 }
 const inferred=new Map();
 function fieldsFor(row){
  const parts=visibleText(row,160).filter(({s,el})=>!reject(el)&&!el.closest('button, [role="button"], [role="checkbox"], label, [class*="attach" i], [title="附件"],[title="有附件"]')&&
   !/^(?:📎|⭐|☆|★|未读|已读|置顶|新邮件|[+\-–—]|·|\+\d+)$/.test(s)&&visible(el));
  const date=parts.findLastIndex(x=>isDate(x.s));
  if(date<2||date>18)return;
  const fields=parts.slice(0,date);
  if(fields.some(({s})=>s==='广告邮件'||s==='AD')||fields.some(x=>x.el.closest('a[href],input,select,textarea,[role="link"]')))return;
  const [from,subject,...more]=fields;
  if(from.s.length>320||isDate(from.s)||!subject.s||from.el===parts[date].el)return;
  const isBold=Number(subject.el.ownerDocument.defaultView.getComputedStyle(subject.el).fontWeight)>=600;
  const split=subject.s.split(/\s+[-–—]\s+/);
  return {
   from:sender(from.el)||from.s,subject:split.shift(),date:parts[date].s,
   preview:clean([...split,...more.map(p=>p.s)].join(' '),800).replace(/^[-–—]\s*/,''),
   unread:isBold||!!row.querySelector('[aria-label="未读"],[title="未读"],[class*="unread" i]'),
   hasAttachments:!!row.querySelector('[class*="attach" i], [title="附件"], [title="有附件"], [aria-label="附件"]')
  };
 }
 if(modern?.shell){
  // Anchor each candidate at the timestamp and stop at its nearest valid
  // row. Never walk past a group or into a neighbouring mail.
  for(const {el,s} of modern.parts){
   if(!isDate(s)||reject(el)||!visible(el))continue;
   for(let row=el.parentElement,depth=0;row&&depth<7;depth++,row=row.parentElement){
    if(row.matches('html,body,main,aside,nav,header,[role="main"],[role="navigation"]')||row.closest('a,button,form,label,[role="button"]'))break;
    if(row.querySelectorAll('input[type="checkbox"],[role="checkbox"]').length>1)break;
    const marker=row.matches('[role="row"],[role="listitem"],[data-mail-id],[data-mailid],li,[class*="list-item"],[class*="mail-item"],[class*="mailitem" i]')||row.querySelector(selectorCheck);
    if(!marker&&!(row.parentElement.children.length>=2&&row.getBoundingClientRect().width>=320&&row.getBoundingClientRect().height<=80))continue;
    const fields=fieldsFor(row);
    if(fields&&fields.date===s){inferred.set(row,fields);break;}
   }
   if(inferred.size>=3000)break;
  }
 }

 const rowSelector=gmail?'tr.zA, [role="main"] :is(tr,[role="row"],[role="listitem"]):is([data-thread-id],[data-legacy-thread-id]), [role="main"] [role="row"]:has(.bog)':
  '#list table.i, #formlist table.i, .mail-list-item, .mail-item, .qm-mail-list-item, .mail-list :is([data-mailid],[data-mail-id],[role="listitem"])';
 const listSelector=gmail?'[role="main"] table.zt, [role="main"] .ae4':'#formlist, .mail-list, .qm-mail-list';
 const subjects=gmail?'.bog, .bqe, .y6 [data-thread-id]':
  '.mail-list-item__subject, .mail-list-item-subject, .mail-item__subject, .mail-item-subject, .mail-subject, .subject, .gt b, .gt u, .gt .tt';
 function describe(row){
  const subject=first(row,subjects)||first(row,gmail?'.y6':'.gt');
  const from=gmail?ui(row,'.yW [email], .zF, .yP').at(-1)||first(row,'.yW'):
   first(row,'.mail-list-item__sender, .mail-list-item-sender, .mail-item__sender, .mail-item-sender, .mail-sender, .sender, td.l .tf, .l [title]')||first(row,'td.l, td.tl');
  if(!subject&&!from)return;
  const date=first(row,gmail?'.xW [title], time':'.dt [title], .mail-list-item__time, .mail-list-item-time, .mail-item__time, .mail-item-time, .mail-time, .date, time')||
   first(row,gmail?'.xW':'.dt');
  const preview=first(row,gmail?'.y2':'.mail-list-item__summary, .mail-list-item-summary, .mail-item__summary, .mail-item-summary, .mail-item-preview, .mail-abstract, .summary, .gt .graytext');
  const summary={subject:text(subject),from:sender(from),date:dateOf(date),preview:text(preview,800).replace(/^[-–—]\s*/,'')};
  const unread=row.matches('.zE, .M, .unread, .is-unread, .mail-item--unread, .mail-list-item--unread, [data-unread="true"]')||
   !!first(row,gmail?'.zF':'.unread-icon');
  const hasAttachments=!!first(row,'.yE, .aZo, .mail-attachment, .attachment-icon, .icon-attachment, [title="有附件"], [title="附件"], [title="Has attachment"], [aria-label="Has attachment"]');
  return {key:opaqueKey(mailID(row),summary),...summary,unread,hasAttachments};
 }
 const rows=[],targets=new Map();
 // A single extra candidate signals that an explicit older request is possible.
 // Action lookups still scan the entire page to reject duplicate keys.
 const limit=Math.min(modern?.shell?3000:150,reading?readLimit+1:3000);
 for(const doc of docs){
  const candidates=new Set(ui(doc,rowSelector)),nested=new Set();
  for(const row of inferred.keys())if(row.ownerDocument===doc){
   candidates.add(row);
   for(let n=row.parentElement;n;n=n.parentElement)nested.add(n);
  }
  // Combine structural and known selectors in the same display order.
  const ordered=inferred.size?[...candidates].sort((a,b)=>a===b?0:a.compareDocumentPosition(b)&4?-1:1):candidates;
  for(const row of ordered){
   if(rows.length>=limit)break;
   const guessed=inferred.get(row);
   if(!gmail&&row.closest('article,[role="article"],[role="textbox"],dialog,button,label,[role="button"],[download],form:not(#formlist)'))continue;
   if(!guessed&&row.parentElement?.closest(rowSelector))continue;
   if(!guessed&&inferred.size){
    let n=row.parentElement;
    while(n&&!inferred.has(n))n=n.parentElement;
    if(n||nested.has(row))continue;
   }
   let item=describe(row);
   if(guessed){
    const {from,subject,date,preview}=guessed;
    const summary={subject:item?.subject||subject,from:item?.from||from,date:item?.date||date,preview:item?.preview||preview};
    item={...summary,key:opaqueKey(mailID(row),summary),unread:item?.unread||guessed.unread,hasAttachments:item?.hasAttachments||guessed.hasAttachments};
   }
   if(!item)continue;
   // Indistinguishable rows cannot safely be opened.
   if(targets.has(item.key)){targets.set(item.key,null);continue;}
   rows.push(item);
   targets.set(item.key,row);
  }
 }
 // A changed or still-loading mailbox must not wipe the cached list.
 const list=rows.length>0||modern?.shell&&modern.total===0||docs.some(doc=>ui(doc,listSelector).some(node=>{
  if(node.closest('[aria-busy="true"]'))return false;
  return !!first(node,'.mail-list-empty, .empty-state, [data-empty="true"]')||
   /^(?:empty inbox|no (?:messages|mail)(?: in [^.!]+)?|(?:收件箱|当前文件夹)?(?:暂无|没有)(?:任何)?邮件)[.!。！]?$/i.test(text(node));
 }));

 // Limit clicks to known navigation/toolbar controls and the selected row.
 // Never submit a form, click an attachment, or follow an arbitrary href.
 function enabled(node,operation){
  if(!node||node.closest('[disabled],[aria-disabled="true"],.disabled,.is-disabled,.T-I-JE,[download],[formaction],input,textarea,select'))return false;
  const button=node.closest('button');
  if(button?.form&&button.type!=='button')return false;
  const link=node.closest('a[href]');
  if(!link)return true;
  if(link.matches('a[href="#"],a[href="#inbox"],a[href="javascript:;"],a[href="javascript:void(0)"]'))return true;
  if(link.protocol!=='https:'||link.origin!==node.ownerDocument.location.origin)return false;
  if(gmail)return operation==='inbox'&&link.hash==='#inbox';
  if(operation==='compose')return link.pathname==='/cgi-bin/compose';
  if(operation==='open')return link.pathname==='/cgi-bin/readmail';
  return link.pathname==='/cgi-bin/mail_list';
 }
 if(action==='open'){
  const row=targets.get(key);
  if(!enabled(row,'open')||row.closest('button,label,[role="button"]'))return false;
  const subject=gmail?null:first(row,subjects);
  const target=subject&&!subject.closest('a,button,label,[role="link"],[role="button"],[download]')?subject:row;
  target.click();
  return true;
 }

 const pager=gmail?':is([gh="mtb"], [role="toolbar"], .aqK) [role="button"], [role="main"] :is(.amD,.amJ)[role="button"]':
  ':is(.pagination, .mail-pagination, .mail-list-toolbar, [role="toolbar"]) :is(a, button, [role="button"])';
 const nav=gmail?'[role="navigation"]':':is(aside,nav,.mail-sidebar, .sidebar, .folder-list, [role="navigation"])';
 const controls={
  next:[gmail?pager:'#nextpage, '+pager,/^(older|next( page)?|下一页|下页|较旧(?:的邮件)?|较早(?:的邮件)?|更早)$/i],
  previous:[gmail?pager:'#prevpage, #prepage, '+pager,/^(newer|previous( page)?|上一页|上页|较新(?:的邮件)?|更新)$/i],
  inbox:[gmail?nav+' a[href$="#inbox"]':'#folder_1, #readmailbtn, '+nav+' :is(a,button,[role="button"],.folder-item)',/^(inbox|收件箱|收信)(?:\s*[(（]?\d+\+?[)）]?)?$/i],
  compose:[gmail?'[gh="cm"][role="button"], .T-I-KE[role="button"], '+nav+' [role="button"]':
   '#composebtn, .mail-sidebar .compose-btn, '+nav+' :is(button,a,[role="button"])',/^(compose|写信|撰写|写邮件|新邮件)$/i]
 };
 function control(name){
  if(!Object.hasOwn(controls,name)||(!list&&['next','previous'].includes(name)))return;
  const [selector,label]=controls[name];
  for(const doc of docs){
   const found=ui(doc,selector).find(node=>{
    if(node.closest(rowSelector)||!enabled(node,name))return false;
    if(node.closest('.adn, .aQH, .mail-attachment, .attachment-list, #attachlist, .mail-detail, .mail-read'))return false;
    const values=[attr(node,'aria-label'),attr(node,'data-tooltip'),attr(node,'title'),text(node)].map(s=>clean(s));
    // Ignore decorative arrows, but reject inconsistent commands. Screen reader
    // labels for the inbox may include an unread count and localized suffix.
    const words=values.filter(v=>/[a-z\u3400-\u9fff]/i.test(v));
    return words.length>0&&words.every(v=>label.test(v)||(name==='inbox'&&/^(inbox|收件箱)[,， ]+\d+\+?\s*(unread( messages?)?|封未读邮件)$/i.test(v)));
   });
   if(found)return found;
  }
 }
 let scroller;
 if(modern?.shell&&modern.address&&rows.length){
  const row=[...targets.values()].find(Boolean);
  for(let parent=row?.parentElement;parent&&parent!==document.body;parent=parent.parentElement){
   if(parent.clientHeight>=60&&parent.scrollHeight>parent.clientHeight+3&&/^(auto|scroll|overlay)$/.test(getComputedStyle(parent).overflowY)){
    scroller=parent;break;
   }
  }
 }
 if(action==='scroll-list'){
  if(!scroller||!key||key.address!==modern.address||!Number.isFinite(key.top)||key.top<0||
     all(document,bodySelector+', [role="dialog"], [contenteditable="true"]').some(visible))return false;
  scroller.scrollTop=Math.min(key.top,scroller.scrollHeight-scroller.clientHeight);
  return true;
 }
 if(!reading){
  const target=control(action);
  if(!target)return false;
  target.click();
  return true;
 }

 function readMessage(doc){
  const body=all(doc,bodySelector).filter(node=>!node.parentElement?.closest(excluded)&&visible(node)).at(-1);
  if(!body)return;
  const container=body.closest(gmail?'.adn, [data-message-id], [data-legacy-message-id]':
   '.mail-detail, .mail-read, .readmail, [data-mail-id], [data-mailid]')||doc;
  const subject=first(gmail?doc:container,gmail?'h2.hP, h2[data-legacy-thread-id]':
   '#subject, #mailSubject, .mail-detail-subject, .mail-read-subject, .mail-subject, .subject');
  const from=first(container,gmail?'.gD[email], .gD, .go[email]':
   '#from, #sendmail, #sendarea [email], .mail-detail-sender, .mail-read-sender, .mail-sender, .sender');
  if(!from&&!subject)return;
  const date=first(container,gmail?'.g3, time':'#sendtime, #sendTime, .mail-detail-time, .mail-read-time, .mail-time, time');
  const names=ui(container,gmail?'.aQH .aV3, .aZo .aV3, .aZo [data-filename]':
   '#attachlist .name, .attachlist .name, .attachment-list .attachment-name, .mail-attachment-name, .attachment-item .file-name');
  const attachments=names.slice(0,64).map(n=>text(n,255)||clean(attr(n,'data-filename'),255)).filter(Boolean);
  const frame=body.matches('iframe')?body:!gmail&&body.querySelector(':scope > iframe:only-child:is([srcdoc], [src="about:blank"], :not([src]))');
  const source=frame?frame.contentDocument?.body:body;
  if(!source)return;
  const content=source.innerText.trim();
  const summary={subject:text(subject),from:sender(from),date:dateOf(date)};
  const id=gmail?(subject&&mailID(subject))||attr(container,'data-legacy-message-id')||attr(container,'data-message-id'):
   attr(container,'data-mail-id')||attr(container,'data-mailid')||attr(body,'data-mail-id');
  return {key:opaqueKey(id,summary),...summary,text:content.slice(0,100000),attachments,...(content.length>100000?{truncated:true}:{})};
 }
 const message=docs.map(readMessage).find(Boolean);
 const result={state:message?'message':list?'list':'unknown',rows,next:!!control('next'),previous:!!control('previous')};
 if(message)result.message=message;
 if(modern?.address)result.address=modern.address;
 if(modern?.shell&&list&&!message){
  result.folder='收件箱';
  if(Number.isSafeInteger(modern.total))result.total=modern.total;
  if(scroller)result.scroll={top:scroller.scrollTop,max:scroller.scrollHeight-scroller.clientHeight,step:Math.max(40,Math.floor(scroller.clientHeight*0.8))};
 }
 const folders=gmail?'[role="navigation"] .aim.ain a, [role="navigation"] a[aria-current="page"]':
  '#folder_1.active, .folder-list .active, .folder-list .selected, .mail-sidebar [aria-current="page"]';
 for(const doc of docs){
  const account=first(doc,accounts);
  const address=addressOf(attr(account,'aria-label')||text(account)||attr(account,'title'));
  const folder=text(first(doc,folders),100).replace(/\s*[(（]\d+\+?[)）]$/,'');
  if(address)result.address=address;
  if(folder&&!result.folder)result.folder=folder;
 }
 return result;
}
