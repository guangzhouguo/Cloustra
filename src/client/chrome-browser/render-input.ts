import type {ChromeRenderAction} from '../../shared/chrome-render';
const segments=(text:string)=>Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(text),part=>part.segment);
/** The native buffer is a suffix typed at the remote caret, so corrections replace only that suffix. */
export function nativeTextActions(previous:string,next:string):ChromeRenderAction[]{const old=segments(previous),current=segments(next);let common=0;while(common<old.length&&common<current.length&&old[common]===current[common])common++;const actions:ChromeRenderAction[]=old.slice(common).map(()=>({kind:'key',key:'Backspace'}));const value=current.slice(common).join('');if(value)actions.push({kind:'text',value});return actions;}
