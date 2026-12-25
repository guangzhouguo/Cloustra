import {useLayoutEffect,useRef,type ComponentPropsWithoutRef,type RefObject} from 'react';
import {useComposerAutosize} from './useComposerAutosize';
import {useSessionText,type workspaceSessionDrafts} from './workspace-session-drafts';

type InputProps=Omit<ComponentPropsWithoutRef<'textarea'>,'value'|'defaultValue'|'children'|'onChange'> & {
 input:RefObject<HTMLTextAreaElement|null>;
 active:boolean;
};

// A controlled textarea also writes defaultValue (its child text node) on
// each edit. In the office shell that invalidates :has() across the transcript.
// Only external edits, e.g. send/restore, need a write to the live value.
export function SessionTextInput({input,active,text,edit,...props}:InputProps & {text:string;edit:(text:string)=>void}){
 const composing=useRef(false);
 // A directory overlay can collapse an unfocused selection without changing the
 // underlying draft. Preserve it only for this editor and this exact text.
 const selection=useRef<{text:string;start:number;end:number;direction:HTMLTextAreaElement['selectionDirection']}|null>(null);
 const wasActive=useRef(active);
 useLayoutEffect(()=>{
  const field=input.current;
  if(!field||!active)return;
  const remember=()=>{
   if(!composing.current)selection.current={text:field.value,start:field.selectionStart,end:field.selectionEnd,direction:field.selectionDirection};
  };
  field.addEventListener('selectionchange',remember);
  return ()=>field.removeEventListener('selectionchange',remember);
 },[input,active]);
 useLayoutEffect(()=>{
  const field=input.current;
  if(field&&!composing.current&&field.value!==text){field.value=text;selection.current=null;}
  const range=selection.current;
  if(field&&active&&!wasActive.current&&!composing.current&&range&&range.text===text&&field.value===text&&
     (field.selectionStart!==range.start||field.selectionEnd!==range.end)){
   field.setSelectionRange(range.start,range.end,range.direction);
  }
  wasActive.current=active;
 },[input,text,active]);
 useComposerAutosize(input,text,active);
 return <textarea {...props} ref={input} onChange={e=>edit(e.currentTarget.value)}
  onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}/>;
}

export function SessionDraftInput({drafts,threadId,...props}:InputProps & {drafts:ReturnType<typeof workspaceSessionDrafts>;threadId:string}){
 const text=useSessionText(drafts,threadId);
 return <SessionTextInput data-update-session={typeof window!=='undefined'&&window.cloustraUpdateWork?threadId:undefined} key={threadId} {...props} text={text} edit={value=>drafts.editText(threadId,value)}/>;
}
