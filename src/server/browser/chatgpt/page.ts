import type {Page} from 'playwright-core';
export interface ChatGptPageObservation {mode:'chat'|'work'|'login'|'unknown';threadId:string|null;origin:string}
export async function observeChatGptPage(page:Page):Promise<ChatGptPageObservation>{
 const url=new URL(page.url());
 const threadId=/^\/c\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?$/i.exec(url.pathname)?.[1]??null;
 // Only application chrome, never conversation text. Unknown DOM stays unavailable.
 const mode=await page.evaluate(()=>{
  const control=[...document.querySelectorAll('nav[aria-label="Chat mode"]')].find(node=>!node.closest('article,[data-message-author-role],[data-testid^="conversation-turn"],[hidden],[inert],[aria-hidden="true"]')&&node.getClientRects().length>0&&getComputedStyle(node).visibility==='visible');
  const selected=control?.querySelector('[aria-pressed="true"],[aria-selected="true"]');
  const label=selected?.textContent?.trim();
  if(label==='Work'||label==='工作')return 'work' as const;
  if((label==='Chat'||label==='聊天')&&document.querySelector('[data-testid="accounts-profile-button"]:not(article *)')&&document.querySelector('#prompt-textarea:not(article *)'))return 'chat' as const;
  if(document.querySelector('input[type="password"],input[autocomplete="username"],input[type="email"]'))return 'login' as const;
  return 'unknown' as const;
 });
 return {mode,threadId,origin:url.origin};
}
