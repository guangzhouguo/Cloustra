/** Only the clean-to-dirty edge crosses the frame boundary, never every keystroke. */
export class OfficeDirtySignal {
  private dirty=false;
  constructor(private notify:()=>void){}
  changed(){if(!this.dirty){this.dirty=true;this.notify();}}
  saved(){this.dirty=false;}
}
/** Page-number chrome is not part of the input path. Collapse bursts into one idle update. */
export function deferredOfficeStatus(update:()=>void,delay=120){
  let timer:ReturnType<typeof setTimeout>|undefined;
  return {
    schedule(){if(timer===undefined)timer=setTimeout(()=>{timer=undefined;update();},delay);},
    dispose(){if(timer!==undefined)clearTimeout(timer);timer=undefined;},
  };
}
