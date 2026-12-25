import {ownWorkspaceValue} from './workspace-read-runtime';
import {useToolWindowEnvironment} from './tool-window-environment';
import { useCallback,useLayoutEffect,useRef,useState } from 'react';
import { installConversationScroll,type ConversationScroll,type ConversationPosition } from './conversation-scroll';
import './conversation-scroll.css';

interface ScrollMemory {getScroll(scope:string):ConversationPosition|undefined;setScroll(scope:string,position:ConversationPosition):void}
export function useSessionScrollMemory():ScrollMemory {
 const [memory]=useState(()=>ownWorkspaceValue('managed-session-scroll',()=>{
  const values=new Map<string,ConversationPosition>();
  return {getScroll:(id:string)=>values.get(id),setScroll:(id:string,position:ConversationPosition)=>{
    values.delete(id);values.set(id,position);
    if(values.size>64)values.delete(values.keys().next().value!);
  }};
 }));
 return memory;
}
export function useConversationScroll(scope:string,active:boolean,memory?:ScrollMemory,onUserTop?:()=>void) {
  const {window}=useToolWindowEnvironment();
  const [viewport,setViewport]=useState<HTMLDivElement|null>(null);
  const [content,setContent]=useState<HTMLDivElement|null>(null);
  const [paused,setPaused]=useState(false);
  const controller=useRef<ConversationScroll|null>(null);
  const reveal=useRef<ConversationScroll|null>(null);
  const topCallback=useRef(onUserTop);topCallback.current=onUserTop;
  const viewportRef=useCallback((element:HTMLDivElement|null)=>setViewport(element),[]);
  const contentRef=useCallback((element:HTMLDivElement|null)=>setContent(element),[]);
  useLayoutEffect(()=>{
    setPaused(false);
    if(!active || !viewport || !content)return;
    const current=installConversationScroll(viewport,content,{window,onPaused:setPaused,initial:memory?.getScroll(scope),onPosition:position=>memory?.setScroll(scope,position),onUserTop:()=>topCallback.current?.()});
    controller.current=current;
    return ()=>{current.destroy();if(controller.current===current)controller.current=null;};
  },[scope,active,viewport,content,memory,window]);
  // A send changes both the message list and the editor height. Measure the
  // new bottom after React commits them, and never scroll a replacement view.
  const revealOnCommit=useCallback(()=>{reveal.current=controller.current;},[]);
  useLayoutEffect(()=>{
    controller.current?.restorePrepend();
    if(reveal.current&&reveal.current===controller.current)reveal.current.reset();
    reveal.current=null;
  });
  // The controller observes content/viewport sizes, including streamed text.
  // Avoid forcing layout on unrelated React updates (drafts, menus, status).
  const jumpToLatest=useCallback(()=>controller.current?.reset('smooth'),[]);
  const preparePrepend=useCallback((onlyIfPaused=false)=>controller.current?.preparePrepend(onlyIfPaused),[]);
  return {viewportRef,contentRef,viewport,paused:active&&paused,jumpToLatest,revealOnCommit,preparePrepend};
}
