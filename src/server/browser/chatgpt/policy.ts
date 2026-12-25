/** Exact origins observed in public OpenAI/Google sign-in; no provider wildcards. */
const OPENAI=new Set(['https://chatgpt.com','https://auth.openai.com']);
const NAVIGATION=new Set([...OPENAI,'https://accounts.google.com']);
// Requested by the real, unauthenticated ChatGPT challenge on 2026-10-22.
// Subresources/iframes only; it never becomes a top-level login destination.
// Google was explicitly selected by the user; its login script, sign-in page,
// and these two static origins were observed on 2026-10-22 without credentials.
const RESOURCES=new Set([...NAVIGATION,'https://challenges.cloudflare.com','https://www.gstatic.com','https://fonts.gstatic.com']);
export function allowChatGptUrl(value:string,kind:'navigation'|'resource'|'socket',testOrigins:string[]=[]):boolean {
 let url:URL;try{url=new URL(value);}catch{return false;}
 if(url.username||url.password)return false;
 const socket=kind==='socket';
 if(socket){if(url.protocol==='wss:')url.protocol='https:';else if(url.protocol==='ws:'&&testOrigins.length)url.protocol='http:';else return false;}
 if(testOrigins.includes(url.origin))return true;
 if(url.protocol!=='https:')return false;
 return (socket?OPENAI:kind==='resource'?RESOURCES:NAVIGATION).has(url.origin);
}
