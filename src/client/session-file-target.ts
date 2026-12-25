import type {FilePreviewSource} from './file-preview-client';

export interface SessionFileTarget {thread:string;application?:string;source:FilePreviewSource}
const targets=new WeakMap<HTMLElement,SessionFileTarget>();
export function sessionFileAt(element:HTMLElement){
  const target=targets.get(element);
  if(!target||target.thread)return target;
  const scope=element.closest<HTMLElement>('[data-location-session]')?.dataset;
  if(scope?.locationSession)return {...target,thread:scope.locationSession,application:scope.locationApp};
}

export function sessionFileTarget(thread:string|null|undefined,source:FilePreviewSource|null,card?:{current:HTMLElement|null}){
  return {
    'data-session-file':source?'':undefined,
    ref:(element:HTMLElement|null)=>{
      if(card)card.current=element;
      if(element&&source)targets.set(element,{thread:thread??'',source});
    },
  };
}
