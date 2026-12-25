import type {WebmailBody,WebmailProvider,WebmailRow} from './webmail.js';

// Limit keys to opaque identities, never a URL, a field value or a raw mail ID.
// The computed-style collector removes data attributes, so also support summaries.
export function webmailKey(provider:WebmailProvider,sourceId:string,summary:object){
 const input=sourceId?'id:'+sourceId:'row:'+JSON.stringify(summary);
 let a=2166136261,b=5381;
 for(let i=0;i<input.length;i++){
  a=Math.imul(a^input.charCodeAt(i),16777619);
  b=Math.imul(b,33)^input.charCodeAt(i);
 }
 return provider+'-'+(a>>>0).toString(36)+'-'+(b>>>0).toString(36);
}

export function sameLetter(a:WebmailRow,b:WebmailRow){
 return a.key===b.key&&a.subject===b.subject&&a.from===b.from&&a.date===b.date&&a.preview===b.preview;
}

// Gmail can abbreviate the same thread's preview differently in two
// independently rendered inboxes. This exception is for comparing live
// sources only. Persisted selections and receipts still use sameLetter.
export function sameGmailExcerpt(a:WebmailRow,b:WebmailRow){
 if(sameLetter(a,b))return true;
 if(!a.key.startsWith('gmail-')||a.key!==b.key||a.subject!==b.subject||a.from!==b.from||
    !a.date||a.date!==b.date||a.hasAttachments!==b.hasAttachments)return false;
 const [short,long]=a.preview.length<b.preview.length?[a.preview,b.preview]:[b.preview,a.preview];
 return short.length>=159&&short.length<=160&&long.length>=180&&
  long.startsWith(short.slice(0,128))&&short.slice(0,128).replace(/[\s\p{Default_Ignorable_Code_Point}]/gu,'').length>=80;
}

// QQ renders a digest of multiple advertising messages as one inbox row.
// Older archives stored it as a regular letter. Do not fetch it as one.
export function isMailGroup(row:WebmailRow){
 return row.key.startsWith('qq-')&&/^广告邮件\s*[(（]?\d+[)）]?$/.test(row.from.trim())&&!row.preview.trim();
}

function dateMatches(row:WebmailRow,value:string){
 if(!row.date||!value||row.date===value)return true;
 if(row.key.startsWith('gmail-')){
  // Gmail's zh-CN list includes the weekday, its message header can omit it.
  // Require both full dates and times. Never match a relative label or zone.
  const stamp=/^(\d{4}年\d{1,2}月\d{1,2}日)(?:周[一二三四五六日天])?\s+(\d{1,2}:\d{2})$/;
  const a=stamp.exec(row.date),b=stamp.exec(value);
  return !!a&&!!b&&a[1]===b[1]&&a[2]===b[2];
 }
 if(!row.key.startsWith('qq-'))return false;
 const clock=/^(\d{1,2}):(\d{2})$/.exec(row.date);
 if(clock){
  const match=/^\d{4}[年./-]\d{1,2}[月./-]\d{1,2}日?\s+(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(value);
  return !!match&&Number(clock[1])===Number(match[1])&&clock[2]===match[2];
 }
 const short=/^(\d{1,2})[/.月-](\d{1,2})日?$/.exec(row.date);
 const full=/^\d{4}[年./-](\d{1,2})[月./-](\d{1,2})日?(?:\s+(?:上午|下午)?\s*\d{1,2}:\d{2}(?::\d{2})?)?$/.exec(value);
 return !!short&&!!full&&Number(short[1])===Number(full[1])&&Number(short[2])===Number(full[2]);
}

// QQ's compact inbox supplies IDs, but the detail can omit its ID and
// only show a day shared by several letters. Never resolve that collision
// by row position, a partial preview or an ID from a different message.
function uniqueQQPreview(candidates:WebmailRow[],selected:WebmailRow,body:WebmailBody){
 const {subject,from,date}=body;
 if(!selected.key.startsWith('qq-')||!date||body.key!==webmailKey('qq','',{subject,from,date}))return false;
 const compact=(s:string)=>s.replace(/\s/g,'');
 const text=compact(body.text),expected=compact(selected.preview);
 if(!text.startsWith(expected))return false;
 let found=false;
 for(const row of candidates){
  const prefix=compact(row.preview);
  if(!row.date||!row.key.startsWith('qq-')||prefix.length<32)return false;
  if(sameLetter(row,selected)){
   if(found)return false;
   found=true;
  }else if(row.key===selected.key||expected.startsWith(prefix)||prefix.startsWith(expected))return false;
 }
 return found;
}

// Without a stable provider id, require a unique candidate under this
// account. A position, or a subject shared by multiple rows, is insufficient.
export function verifiedLetter(rows:WebmailRow[],selected:WebmailRow,body:WebmailBody){
 const matches=(r:WebmailRow)=>r.subject===body.subject&&r.from===body.from;
 if(isMailGroup(selected)||!matches(selected)||!body.text.trim())return;
 if(body.key!==selected.key){
  if(!body.subject||!body.from||!dateMatches(selected,body.date))return;
  const candidates=rows.filter(r=>matches(r)&&dateMatches(r,body.date));
  if(rows.some(r=>r.key===body.key))return;
  if(candidates.length===1){
   if(!sameGmailExcerpt(candidates[0],selected))return;
  }else if(!uniqueQQPreview(candidates,selected,body))return;
 }
 return {...body,key:selected.key};
}
