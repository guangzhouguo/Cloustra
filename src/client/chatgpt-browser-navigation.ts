import {computerBasePath} from './computer-scope';
export const OPEN_CHATGPT_BROWSER='butler:open-chatgpt-browser';
export function openChatGptBrowser(sessionId:string):void{
 if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(sessionId))return;
 window.dispatchEvent(new CustomEvent(OPEN_CHATGPT_BROWSER,{detail:{computer:computerBasePath(),sessionId}}));
}
