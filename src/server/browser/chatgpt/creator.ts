import type {PersonalModelGate} from '../../brain-inference/personal-model-gate.js';
import {z} from 'zod';
import {observeChatGptPage} from './page.js';
import type {ChatGptBrowserHost} from './host.js';
export type BrowserChatDispatch={phase:'not-sent';reason:string}|{phase:'unconfirmed';threadId?:string};
interface Dispatch {generation:string;prompt:string;signal:AbortSignal;beforeDispatch:()=>Promise<void>}
/** Application-owned page operations only. The caller cannot supply a URL or script. */
export class ChatGptWebCreator {
 constructor(private readonly options:{host:ChatGptBrowserHost;getGeneration:()=>string;canNavigate?:()=>boolean;personalGate?:PersonalModelGate}){}
 async assertPrivateThread(threadId:string,marker:string,expectedReply?:string):Promise<boolean>{
  if(!z.string().uuid().safeParse(threadId).success||!marker||this.options.canNavigate?.()===false)return false;
  return this.options.host.withPage(async page=>{
   try{
    if(this.options.canNavigate?.()===false)return false;
    await page.goto(new URL('/c/'+threadId,this.options.host.entryUrl).href,{waitUntil:'domcontentloaded'});
    const observed=await observeChatGptPage(page);
    if(observed.mode!=='chat'||observed.threadId!==threadId)return false;
    return await page.locator('[data-message-author-role="user"],[data-message-author-role="assistant"]').evaluateAll((nodes,expected)=>nodes.some((node,index)=>node.getAttribute('data-message-author-role')==='user'&&(node as HTMLElement).innerText.replaceAll('\r\n','\n').trim()===expected.marker.replaceAll('\r\n','\n').trim()&&(expected.reply===undefined||(nodes[index+1]?.getAttribute('data-message-author-role')==='assistant'&&(nodes[index+1] as HTMLElement).innerText.replaceAll('\r\n','\n').trim()===expected.reply.replaceAll('\r\n','\n').trim()))),{marker,reply:expectedReply});
   }catch{return false;}
  });
 }
 async dispatchNewChat(input:Dispatch):Promise<BrowserChatDispatch>{
  if(!this.options.personalGate)return this.dispatchPersonal(input);
  // The creator records uncertainty itself once a click may have happened.
  let admitted=false;
  try{return await this.options.personalGate.run(()=>{admitted=true;return this.dispatchPersonal(input);});}
  catch(error){if(admitted)throw error;return {phase:'not-sent',reason:'此操作需要个人 ChatGPT 来源；当前账号的推理来源无法执行。'};}
 }
 private async dispatchPersonal(input:Dispatch):Promise<BrowserChatDispatch>{
  const no=(reason:string):BrowserChatDispatch=>({phase:'not-sent',reason});
  if(input.signal.aborted||input.generation!==this.options.getGeneration())return no('连接已变化，请重新验证。');
  if(this.options.canNavigate?.()===false)return no('请先关闭人工登录窗口，再执行新建或验证。');
  if(typeof input.prompt!=='string'||!input.prompt.trim())return no('没有可发送的消息。');
  return this.options.host.withPage(async page=>{
   let attempted=false;
   try{
    const fresh=()=>{input.signal.throwIfAborted();if(input.generation!==this.options.getGeneration()||this.options.canNavigate?.()===false)throw Error('Connection changed');};
    const emptyTarget=async()=>{
     const observed=await observeChatGptPage(page);
     return page.url()===new URL(this.options.host.entryUrl).href&&observed.mode==='chat'&&observed.threadId===null&&await page.locator('[data-message-author-role="user"],[data-message-author-role="assistant"]').count()===0;
    };
    fresh();await page.goto(this.options.host.entryUrl,{waitUntil:'domcontentloaded'});fresh();
    if(!await emptyTarget())return no('尚未确认空白普通 Chat 页面，没有发送。');
    const editor=page.locator('#prompt-textarea[contenteditable="true"]'),button=page.locator('[data-testid="send-button"]');
    if(await editor.count()!==1||await button.count()!==1)return no('ChatGPT 页面已变化，无法安全新建。');
    await editor.fill(input.prompt);
    await button.waitFor({state:'visible',timeout:4000});
    // Wait for enabled state without dispatching input or clicking again.
    const handle=await button.elementHandle();if(!handle)return no('发送控件不可用。');
    await page.waitForFunction(node=>!!node&&node.isConnected&&!(node as HTMLButtonElement).disabled&&node.getAttribute('aria-disabled')!=='true',handle,{timeout:4000});
    fresh();if(!await emptyTarget())return no('普通 Chat 新建目标已变化，请重新核对。');
    await input.beforeDispatch();fresh();
    if(!await emptyTarget())return no('登录、模式或新建目标已变化，没有发送。');
    // From this boundary onwards, any loss is uncertain. Exactly one DOM click.
    attempted=true;
    await handle.evaluate((node,entry)=>{
     if(location.href!==entry||document.querySelector('[data-message-author-role="user"],[data-message-author-role="assistant"]'))throw Error('Changed new conversation target');
     if(!node.isConnected||(node as HTMLButtonElement).disabled||node.getAttribute('aria-disabled')==='true')throw Error('Changed send control');
     (node as HTMLElement).click();
    },new URL(this.options.host.entryUrl).href);
    await page.waitForURL(url=>/^\/c\/[0-9a-f-]{36}\/?$/i.test(url.pathname),{timeout:4000}).catch(()=>{});
    const observed=await observeChatGptPage(page);
    return {phase:'unconfirmed',...(observed.mode==='chat'&&observed.threadId?{threadId:observed.threadId}:{})};
   }catch{return attempted?{phase:'unconfirmed'}:no('未执行发送；请核对网页登录、连接和本机存储后重试。');}
  });
 }
}
