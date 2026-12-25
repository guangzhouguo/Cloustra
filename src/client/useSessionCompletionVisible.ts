import {useLayoutEffect,useState} from 'react';
import type {SessionDetail,SessionTurn} from '../shared/types';
import {documentSurfaceVisible,watchDocumentSurface} from './app-surface-visibility';
import {sessionItemKey} from '../shared/session-sync';

// Following the bottom and seeing the completed reply are different things:
// status/footer space may remain below a reply the user has already read.
export function useSessionCompletionVisible(detail:Pick<SessionDetail,'session'|'latestTurn'|'items'>|null,viewport:HTMLElement|null,active:boolean,turn:SessionTurn|null|undefined=detail?.latestTurn) {
  const reply=turn?.status==='completed'?detail?.items.findLast(item=>
    (item.turnId===turn.id||item.id===turn.id)&&item.role==='assistant'&&item.assistantPhase!=='commentary'):undefined;
  const itemKey=reply?sessionItemKey(reply):null;
  const key=itemKey&&detail?`${detail.session.provider}:${detail.session.id}:${turn?.ordinal}:${itemKey}`:'';
  const [visible,setVisible]=useState('');
  useLayoutEffect(()=>{
    if(!active||!viewport||!itemKey||!key)return;
    const doc=viewport.ownerDocument,win=doc.defaultView;
    if(!win)return;
    const history=Array.from(viewport.querySelectorAll<HTMLElement>('[data-session-history]')).find(el=>!el.hidden);
    const element=Array.from((history??viewport).querySelectorAll<HTMLElement>('[data-session-item-key]')).find(el=>el.dataset.sessionItemKey===itemKey);
    if(!element)return;
    let frame=0;
    const check=()=>{
      frame=0;
      const root=viewport.getBoundingClientRect(),rect=element.getBoundingClientRect();
      const bottom=Math.min(root.bottom,win.innerHeight),top=Math.max(root.top,0);
      // A visible secondary tool window cannot read a reply on behalf of the
      // chat. Only acknowledge the actual reply in its focused document.
      const seen=documentSurfaceVisible(doc)&&doc.hasFocus()&&element.getClientRects().length>0&&rect.height>0&&
        rect.bottom>top&&rect.bottom<=bottom+1&&rect.right>Math.max(root.left,0)&&rect.left<Math.min(root.right,win.innerWidth);
      setVisible(current=>seen?key:current===key?'':current);
    };
    const schedule=()=>{if(!frame)frame=win.requestAnimationFrame(check);};
    const resize=new ResizeObserver(schedule);resize.observe(viewport);resize.observe(element);
    viewport.addEventListener('scroll',schedule,{passive:true});
    const unwatch=watchDocumentSurface(doc,schedule);
    win.addEventListener('focus',schedule);win.addEventListener('blur',schedule);win.addEventListener('resize',schedule);
    check();
    return()=>{win.cancelAnimationFrame(frame);resize.disconnect();viewport.removeEventListener('scroll',schedule);unwatch();win.removeEventListener('focus',schedule);win.removeEventListener('blur',schedule);win.removeEventListener('resize',schedule);};
  },[active,viewport,key,itemKey,detail]);
  return active&&!!key&&visible===key;
}
